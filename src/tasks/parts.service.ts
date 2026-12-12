import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { parseUrn } from '@tunako/contracts';
import { Db, Fga } from '@tunako/nest';
import { Access, type Lens } from '../access';
import { type TaskRow, UUID } from '../model';
import { Peers } from '../peers';
import { bad, newId } from '../util';
import { TasksService } from './tasks.service';

const CHECKLIST_DONE =
  'UPDATE checklist_items SET text = $2, done = $3, position = $4 WHERE id = $1 RETURNING id, text, done, position';

/** What hangs on a task: watchers, the checklist, Drive attachments, links to other apps, the activity. */
@Injectable()
export class TaskParts {
  constructor(
    private readonly db: Db,
    private readonly fga: Fga,
    private readonly access: Access,
    private readonly tasks: TasksService,
    private readonly peers: Peers,
  ) {}

  // ---- watchers ----

  /** An editor adds anybody; a person adds themselves (and removes themselves). */
  private async watcherRight(lens: Lens, taskId: string, userId: string): Promise<TaskRow> {
    const { task } = await this.tasks.load(lens, taskId);
    if (userId !== lens.userId && !(await lens.canEditTask(task)))
      throw new ForbiddenException('not allowed');
    return task;
  }

  async addWatcher(lens: Lens, taskId: string, userId: string): Promise<void> {
    const task = await this.watcherRight(lens, taskId, userId);
    const added = await this.db.tx(async (tx) => {
      const { rowCount } = await tx.query(
        'INSERT INTO task_watchers (task_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [task.id, userId],
      );
      if (rowCount) await this.tasks.activity(tx, task.id, lens.userId, 'watcher-added', { userId });
      return !!rowCount;
    });
    if (added)
      await this.access.write([{ user: `user:${userId}`, relation: 'watcher', object: `task:${task.id}` }]);
  }

  async removeWatcher(lens: Lens, taskId: string, userId: string): Promise<void> {
    const task = await this.watcherRight(lens, taskId, userId);
    const removed = await this.db.tx(async (tx) => {
      const { rowCount } = await tx.query('DELETE FROM task_watchers WHERE task_id = $1 AND user_id = $2', [
        task.id,
        userId,
      ]);
      if (rowCount) await this.tasks.activity(tx, task.id, lens.userId, 'watcher-removed', { userId });
      return !!rowCount;
    });
    if (removed)
      await this.access.remove([{ user: `user:${userId}`, relation: 'watcher', object: `task:${task.id}` }]);
  }

  // ---- checklist ----

  async addItem(lens: Lens, taskId: string, text: string, position?: number) {
    const { task } = await this.tasks.loadForEdit(lens, taskId);
    const { rows } = await this.db.query<{ n: number }>(
      'SELECT coalesce(max(position), -1) + 1 AS n FROM checklist_items WHERE task_id = $1',
      [task.id],
    );
    const at = position ?? rows[0].n;
    await this.db.query(
      'UPDATE checklist_items SET position = position + 1 WHERE task_id = $1 AND position >= $2',
      [task.id, at],
    );
    const { rows: made } = await this.db.query(
      'INSERT INTO checklist_items (id, task_id, text, position) VALUES ($1, $2, $3, $4) RETURNING id, text, done, position',
      [newId(), task.id, text, at],
    );
    return made[0];
  }

  private async item(lens: Lens, id: string) {
    const { rows } = UUID.test(id)
      ? await this.db.query<{ id: string; task_id: string; text: string; done: boolean; position: number }>(
          'SELECT * FROM checklist_items WHERE id = $1',
          [id],
        )
      : { rows: [] };
    if (!rows[0]) throw new ForbiddenException('not allowed');
    await this.tasks.loadForEdit(lens, rows[0].task_id);
    return rows[0];
  }

  async patchItem(lens: Lens, id: string, p: { text?: string; done?: boolean; position?: number }) {
    const it = await this.item(lens, id);
    const { rows } = await this.db.query(CHECKLIST_DONE, [
      id,
      p.text ?? it.text,
      p.done ?? it.done,
      p.position ?? it.position,
    ]);
    return rows[0];
  }

  async removeItem(lens: Lens, id: string): Promise<void> {
    await this.item(lens, id);
    await this.db.query('DELETE FROM checklist_items WHERE id = $1', [id]);
  }

  // ---- attachments ----

  /**
   * The file stays in Drive. Tasks shares it with the audience of the project by writing the `project#viewer`
   * reader tuple on the file (the model allows it), which only its owner may do; anybody else gets the
   * attachment and a warning that people cannot open it yet.
   */
  async attach(lens: Lens, taskId: string, fileUrn: string) {
    const { task } = await this.tasks.loadForEdit(lens, taskId);
    const p = parseUrn(fileUrn);
    if (p?.app !== 'drive' || p.type !== 'file') bad('fileUrn must be a Drive file');
    if (!this.peers.enabled('drive')) throw new ConflictException('Drive is not enabled');
    if (!(await this.fga.canView(lens.userId, fileUrn)))
      throw new ForbiddenException('you may not view that file');
    let warning: string | null = null;
    if (task.project_id) {
      const object = `file:${p?.id}`;
      if (await this.fga.check(`user:${lens.userId}`, 'owner', object)) {
        await this.access.write([{ user: `project:${task.project_id}#viewer`, relation: 'reader', object }]);
      } else {
        warning = 'Le fichier n’est pas partagé avec le projet : seul son propriétaire peut le partager.';
      }
    }
    const { rows } = await this.db.query<{ id: string; added_at: Date }>(
      `INSERT INTO attachments (id, task_id, file_urn, added_by, share_warning) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (task_id, file_urn) DO UPDATE SET share_warning = $5 RETURNING id, added_at`,
      [newId(), task.id, fileUrn, lens.userId, warning],
    );
    await this.db.tx((tx) => this.tasks.activity(tx, task.id, lens.userId, 'attached', { fileUrn }));
    return {
      id: rows[0].id,
      fileUrn,
      addedBy: lens.userId,
      addedAt: rows[0].added_at.toISOString(),
      shareWarning: warning,
    };
  }

  async detach(lens: Lens, taskId: string, attachmentId: string): Promise<void> {
    const { task } = await this.tasks.loadForEdit(lens, taskId);
    const { rows } = UUID.test(attachmentId)
      ? await this.db.query<{ file_urn: string }>(
          'DELETE FROM attachments WHERE id = $1 AND task_id = $2 RETURNING file_urn',
          [attachmentId, task.id],
        )
      : { rows: [] };
    if (!rows[0]) throw new NotFoundException('unknown attachment');
    await this.db.tx((tx) =>
      this.tasks.activity(tx, task.id, lens.userId, 'detached', { fileUrn: rows[0].file_urn }),
    );
  }

  // ---- links ----

  async addLink(lens: Lens, taskId: string, urn: string, rel: string, token?: string) {
    const { task } = await this.tasks.loadForEdit(lens, taskId);
    await this.tasks.mustView(urn, token, lens);
    const { rows } = await this.db.query<{ id: string }>(
      'INSERT INTO task_links (id, task_id, urn, rel) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING id',
      [newId(), task.id, urn, rel],
    );
    if (!rows[0]) throw new ConflictException('already linked');
    await this.db.tx((tx) => this.tasks.activity(tx, task.id, lens.userId, 'linked', { urn }));
    return { id: rows[0].id, urn, rel };
  }

  async removeLink(lens: Lens, taskId: string, linkId: string): Promise<void> {
    const { task } = await this.tasks.loadForEdit(lens, taskId);
    if (UUID.test(linkId))
      await this.db.query('DELETE FROM task_links WHERE id = $1 AND task_id = $2', [linkId, task.id]);
  }

  // ---- activity ----

  async activity(lens: Lens, taskId: string, q: { limit?: string; cursor?: string }) {
    const { task } = await this.tasks.load(lens, taskId);
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50));
    const { rows } = await this.db.query<{
      id: string;
      at: Date;
      actor_id: string;
      action: string;
      detail: Record<string, unknown>;
    }>(
      `SELECT id, at, actor_id, action, detail FROM activity WHERE task_id = $1 AND ($2::timestamptz IS NULL OR at < $2)
       ORDER BY at DESC, id LIMIT $3`,
      [task.id, q.cursor ?? null, limit + 1],
    );
    const page = rows.slice(0, limit);
    return {
      items: page.map((r) => ({
        id: r.id,
        at: r.at.toISOString(),
        actorId: r.actor_id,
        action: r.action,
        detail: r.detail,
      })),
      nextCursor: rows.length > limit ? page[page.length - 1].at.toISOString() : null,
    };
  }
}

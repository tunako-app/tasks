import { BadRequestException, Injectable } from '@nestjs/common';
import { Db, Outbox } from '@tunako/nest';
import { Access, Effects, type Lens } from '../access';
import { SettingsService } from '../admin/settings.service';
import { Emit } from '../emit';
import { type ProjectRow, type TaskRow, UUID } from '../model';
import { Urns } from '../urns';
import { newId } from '../util';

export type HandoverReason = 'departure' | 'disabled' | 'admin';

interface HandoverRow {
  id: string;
  from_user_id: string;
  to_user_id: string;
  reason: HandoverReason;
  count: number;
  tasks: Array<{ taskUrn: string; title: string; projectName: string | null; dueOn: string | null }>;
  at: Date;
}

const handoverJson = (h: HandoverRow) => ({
  id: h.id,
  fromUserId: h.from_user_id,
  toUserId: h.to_user_id,
  reason: h.reason,
  count: h.count,
  at: h.at.toISOString(),
  tasks: h.tasks,
});

/**
 * Handing the open tasks of somebody to somebody else: at a departure (People says to whom), by hand (an admin),
 * and the account ID disabled (taken off the queue, listed to the owners of their projects, never moved alone).
 */
@Injectable()
export class HandoverService {
  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly settings: SettingsService,
    private readonly emit: Emit,
    private readonly urns: Urns,
  ) {}

  /**
   * Every open task of `from` (or the ones in `taskIds`) goes to `to`; the done ones stay in the old name. A task
   * in the leaver's personal list leaves it (it would be read only once the list is closed), then the personal
   * lists are closed. One `handover.completed` carries the list, and each task has its own `task.assigned`.
   */
  async handOver(
    from: string,
    to: string,
    reason: HandoverReason,
    actor: string,
    taskIds?: string[],
  ): Promise<HandoverRow | null> {
    const fx = new Effects();
    const done = await this.db.tx(async (tx) => {
      const { rows: tasks } = await tx.query<TaskRow & { personal: boolean }>(
        `SELECT t.*, coalesce(p.kind = 'personal', false) AS personal FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
         WHERE t.assignee_id = $1 AND t.status <> 'done' AND ($2::uuid[] IS NULL OR t.id = ANY($2::uuid[])) ORDER BY t.created_at`,
        [from, taskIds ? taskIds.filter((i) => UUID.test(i)) : null],
      );
      if (tasks.length === 0 && !taskIds) {
        await this.closePersonalLists(tx, from);
        await tx.query('DELETE FROM disabled_accounts WHERE user_id = $1', [from]);
        return null;
      }
      const list: HandoverRow['tasks'] = [];
      for (const t of tasks) {
        const { rows } = await tx.query<TaskRow>(
          `UPDATE tasks SET assignee_id = $2, assignee_disabled = false, reminded_for = NULL, updated_at = now(),
             project_id = CASE WHEN $3 THEN NULL ELSE project_id END, section_id = CASE WHEN $3 THEN NULL ELSE section_id END
           WHERE id = $1 RETURNING *`,
          [t.id, to, t.personal],
        );
        const next = rows[0];
        const { rows: w } = await tx.query<{ user_id: string }>(
          'SELECT user_id FROM task_watchers WHERE task_id = $1',
          [t.id],
        );
        const watchers = w.map((x) => x.user_id);
        fx.remove.push(...this.access.taskTuples(t, watchers));
        fx.write.push(...this.access.taskTuples(next, watchers));
        const project = next.project_id ? await this.project(tx, next.project_id) : null;
        await tx.query(
          'INSERT INTO activity (id, task_id, actor_id, action, detail) VALUES ($1,$2,$3,$4,$5)',
          [newId(), t.id, actor, 'assigned', JSON.stringify({ from, to, reason })],
        );
        await this.emit.assigned(tx, { task: next, project, watchers }, actor, from, reason);
        list.push({
          taskUrn: this.urns.task(t.id),
          title: t.title,
          projectName: project?.name ?? null,
          dueOn: t.due_on,
        });
      }
      await this.closePersonalLists(tx, from);
      await tx.query('DELETE FROM disabled_accounts WHERE user_id = $1', [from]);
      const id = newId();
      const { rows } = await tx.query<HandoverRow>(
        'INSERT INTO handovers (id, from_user_id, to_user_id, reason, count, tasks) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
        [id, from, to, reason, list.length, JSON.stringify(list.slice(0, 200))],
      );
      if (list.length > 0)
        await this.outbox.add(
          tx,
          'app.tunako.tasks.handover.completed',
          this.urns.user(from),
          {
            fromUserId: from,
            toUserId: to,
            reason,
            count: list.length,
            tasks: tasks.slice(0, 200).map((t, i) => ({
              taskUrn: list[i].taskUrn,
              title: t.title,
              projectUrn: t.personal || !t.project_id ? null : this.urns.project(t.project_id),
              dueOn: t.due_on,
            })),
            refs: [],
          },
          actor,
        );
      await this.settings.journal(tx, 'handover.created', actor, this.urns.user(from), {
        to,
        reason,
        count: list.length,
      });
      return list.length > 0 ? rows[0] : null;
    });
    await this.access.apply(fx);
    return done;
  }

  private async project(tx: Pick<Db, 'query'>, id: string): Promise<ProjectRow | null> {
    const { rows } = await tx.query<ProjectRow>('SELECT * FROM projects WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  private async closePersonalLists(tx: Pick<Db, 'query'>, userId: string): Promise<void> {
    await tx.query(
      "UPDATE projects SET status = 'archived', archived_at = coalesce(archived_at, now()), updated_at = now() WHERE kind = 'personal' AND owner_id = $1 AND status <> 'archived'",
      [userId],
    );
  }

  // ---- a disabled account ----

  /** Takes the open tasks off the person's queue and remembers who is waiting for an owner. */
  async accountDisabled(userId: string): Promise<void> {
    await this.db.tx(async (tx) => {
      await tx.query('INSERT INTO disabled_accounts (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
      await tx.query(
        "UPDATE tasks SET assignee_disabled = true, updated_at = now() WHERE assignee_id = $1 AND status <> 'done'",
        [userId],
      );
      await tx.query('UPDATE directory_users SET disabled = true WHERE user_id = $1', [userId]);
    });
  }

  /** The account is back (a suspension ended): its tasks return to its queue. */
  async accountEnabled(userId: string): Promise<void> {
    await this.db.tx(async (tx) => {
      await tx.query('DELETE FROM disabled_accounts WHERE user_id = $1', [userId]);
      await tx.query('UPDATE tasks SET assignee_disabled = false WHERE assignee_id = $1', [userId]);
      await tx.query('UPDATE directory_users SET disabled = false WHERE user_id = $1', [userId]);
    });
  }

  // ---- the admin screen ----

  async list(lens: Lens, q: { limit?: string; cursor?: string }) {
    this.settings.requireAdmin(lens);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const { rows } = await this.db.query<HandoverRow>(
      'SELECT * FROM handovers WHERE ($2::timestamptz IS NULL OR at < $2) ORDER BY at DESC LIMIT $1',
      [limit + 1, q.cursor ?? null],
    );
    const page = rows.slice(0, limit);
    const { rows: pending } = await this.db.query<{
      user_id: string;
      disabled_at: Date;
      open: string;
      owners: string[];
    }>(
      `SELECT d.user_id, d.disabled_at,
         (SELECT count(*) FROM tasks t WHERE t.assignee_id = d.user_id AND t.status <> 'done') AS open,
         coalesce((SELECT array_agg(DISTINCT p.owner_id) FROM tasks t JOIN projects p ON p.id = t.project_id
                   WHERE t.assignee_id = d.user_id AND t.status <> 'done' AND p.owner_id IS NOT NULL AND p.kind <> 'personal'), '{}') AS owners
       FROM disabled_accounts d ORDER BY d.disabled_at DESC`,
    );
    return {
      items: page.map(handoverJson),
      pendingDisabled: pending
        .filter((r) => Number(r.open) > 0)
        .map((r) => ({
          userId: r.user_id,
          disabledAt: r.disabled_at.toISOString(),
          openTasks: Number(r.open),
          projectOwnerIds: r.owners,
        })),
      nextCursor: rows.length > limit ? page[page.length - 1].at.toISOString() : null,
    };
  }

  async create(lens: Lens, body: { fromUserId: string; toUserId: string; taskIds?: string[] }) {
    this.settings.requireAdmin(lens);
    if (body.fromUserId === body.toUserId) throw new BadRequestException('the two users are the same');
    const { rows } = await this.db.query<{ disabled: boolean }>(
      'SELECT disabled FROM directory_users WHERE user_id = $1',
      [body.toUserId],
    );
    if (rows[0]?.disabled) throw new BadRequestException('the account of the new owner is disabled');
    const done = await this.handOver(body.fromUserId, body.toUserId, 'admin', lens.userId, body.taskIds);
    return done
      ? handoverJson(done)
      : {
          id: null,
          fromUserId: body.fromUserId,
          toUserId: body.toUserId,
          reason: 'admin',
          count: 0,
          at: new Date().toISOString(),
          tasks: [],
        };
  }
}

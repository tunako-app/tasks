import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { parseUrn } from '@tunako/contracts';
import { Db, Fga, Outbox, type Tuple } from '@tunako/nest';
import { Access, Effects, type Lens } from '../access';
import { Clock } from '../clock';
import { Emit, type Facts } from '../emit';
import {
  iso,
  PRIORITIES,
  type ProjectRow,
  STATUSES,
  type Status,
  statusName,
  type TaskRow,
  type Tx,
  UUID,
} from '../model';
import { Peers } from '../peers';
import { nextDue } from '../recurrence';
import { Urns } from '../urns';
import { bad, newId } from '../util';
import type { TaskInput, TaskPatch } from './input';

export type TaskJson = Record<string, unknown>;

export interface ListQuery {
  projectId?: string;
  sectionId?: string;
  assigneeId?: string;
  watcherId?: string;
  status?: string | string[];
  labelId?: string;
  priority?: string;
  dueFrom?: string;
  dueTo?: string;
  overdue?: string;
  sourceApp?: string;
  sourceUrn?: string;
  linkedUrn?: string;
  parentId?: string;
  topLevel?: string;
  assigneeDisabled?: string;
  q?: string;
  sort?: string;
  limit?: string;
  cursor?: string;
}

const list = (v: string | string[] | undefined): string[] =>
  v === undefined ? [] : Array.isArray(v) ? v : [v];
const truthy = (v: string | undefined) => v === 'true' || v === '1';
const WATCHING = 'EXISTS (SELECT 1 FROM task_watchers w WHERE w.task_id = t.id AND w.user_id = $1)';

/** Where a person stands with a task: the row, and whether they watch it (the model's `watcher`). */
export interface Loaded {
  task: TaskRow;
  project: ProjectRow | null;
}

/**
 * Tasks: the data and the rules of one task. Controllers only delegate here. Rights are the caller's
 * {@link Lens}; the creation, the update, the completion and the deletion each write what they must (the
 * activity line, the events through the outbox) in one transaction and the OpenFGA tuples right after it.
 */
@Injectable()
export class TasksService {
  constructor(
    private readonly db: Db,
    private readonly fga: Fga,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly clock: Clock,
    private readonly emit: Emit,
    private readonly urns: Urns,
    private readonly peers: Peers,
  ) {}

  // ---- loading ----

  async project(q: Pick<Db, 'query'>, id: string): Promise<ProjectRow | null> {
    if (!UUID.test(id)) return null;
    const { rows } = await q.query<ProjectRow>('SELECT * FROM projects WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  /** The task and its project, or 403: a task the caller may not see is answered like one that does not exist. */
  async load(lens: Lens, id: string): Promise<Loaded> {
    const { rows } = UUID.test(id)
      ? await this.db.query<TaskRow>(`SELECT t.*, ${WATCHING} AS watching FROM tasks t WHERE t.id = $2`, [
          lens.userId,
          id,
        ])
      : { rows: [] as TaskRow[] };
    const task = rows[0];
    if (!task || !(await lens.canViewTask(task))) throw new ForbiddenException('not allowed');
    return { task, project: task.project_id ? await this.project(this.db, task.project_id) : null };
  }

  /** An edit is for the people who may edit the task, and never on an archived project. */
  async loadForEdit(lens: Lens, id: string): Promise<Loaded> {
    const loaded = await this.load(lens, id);
    if (!(await lens.canEditTask(loaded.task))) throw new ForbiddenException('not allowed');
    if (loaded.project?.status === 'archived') throw new ConflictException('the project is archived');
    return loaded;
  }

  // ---- what a task looks like ----

  async view(rows: TaskRow[], lens: Lens): Promise<TaskJson[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const one = async <T extends object>(sql: string, params: unknown[]) =>
      (await this.db.query<T>(sql, params)).rows;
    const labels = await one<{
      task_id: string;
      id: string;
      project_id: string;
      name: string;
      color: string;
    }>(
      `SELECT tl.task_id, l.id, l.project_id, l.name, l.color FROM task_labels tl
       JOIN labels l ON l.id = tl.label_id WHERE tl.task_id = ANY($1) ORDER BY lower(l.name)`,
      [ids],
    );
    const watchers = await one<{ task_id: string; user_id: string }>(
      'SELECT task_id, user_id FROM task_watchers WHERE task_id = ANY($1) ORDER BY user_id',
      [ids],
    );
    const counts = (sql: string) => one<{ k: string; total: string; done: string }>(sql, [ids]);
    const subtasks = await counts(
      `SELECT parent_id AS k, count(*) AS total, count(*) FILTER (WHERE status = 'done') AS done
       FROM tasks WHERE parent_id = ANY($1) GROUP BY parent_id`,
    );
    const checks = await counts(
      `SELECT task_id AS k, count(*) AS total, count(*) FILTER (WHERE done) AS done
       FROM checklist_items WHERE task_id = ANY($1) GROUP BY task_id`,
    );
    const files = await counts(
      'SELECT task_id AS k, count(*) AS total, 0 AS done FROM attachments WHERE task_id = ANY($1) GROUP BY task_id',
    );
    const talk = await counts(
      'SELECT task_id AS k, count(*) AS total, 0 AS done FROM comments WHERE task_id = ANY($1) GROUP BY task_id',
    );
    const projectIds = [...new Set(rows.map((r) => r.project_id).filter((p): p is string => !!p))];
    const projects = new Map(
      (await one<ProjectRow>('SELECT * FROM projects WHERE id = ANY($1)', [projectIds])).map((p) => [
        p.id,
        p,
      ]),
    );
    const by = <T extends { task_id?: string; k?: string }>(list: T[]) => {
      const m = new Map<string, T[]>();
      for (const x of list) {
        const key = (x.task_id ?? x.k) as string;
        m.set(key, [...(m.get(key) ?? []), x]);
      }
      return m;
    };
    const labelsBy = by(labels);
    const watchersBy = by(watchers);
    const pair = (m: Map<string, Array<{ total: string; done: string }>>, id: string) => ({
      total: Number(m.get(id)?.[0]?.total ?? 0),
      done: Number(m.get(id)?.[0]?.done ?? 0),
    });
    const subBy = by(subtasks);
    const checkBy = by(checks);
    const fileBy = by(files);
    const talkBy = by(talk);
    const today = this.clock.today();
    const out: TaskJson[] = [];
    for (const t of rows) {
      const p = t.project_id ? (projects.get(t.project_id) ?? null) : null;
      out.push({
        id: t.id,
        urn: this.urns.task(t.id),
        title: t.title,
        description: t.description,
        status: t.status,
        statusLabel: statusName(p, t.status),
        priority: t.priority,
        projectId: t.project_id,
        projectUrn: t.project_id ? this.urns.project(t.project_id) : null,
        projectName: p?.name ?? null,
        sectionId: t.section_id,
        parentId: t.parent_id,
        position: t.position,
        createdBy: t.created_by,
        assigneeId: t.assignee_id,
        assigneeDisabled: t.assignee_disabled,
        watcherIds: (watchersBy.get(t.id) ?? []).map((w) => w.user_id),
        dueOn: t.due_on,
        dueTime: t.due_time,
        overdue: t.due_on !== null && t.due_on < today && t.status !== 'done',
        reminder: t.reminder,
        recurrence: t.recurrence,
        labels: (labelsBy.get(t.id) ?? []).map((l) => ({
          id: l.id,
          projectId: l.project_id,
          name: l.name,
          color: l.color,
        })),
        source: t.source_urn
          ? {
              app: t.source_app ?? (parseUrn(t.source_urn)?.app as string),
              urn: t.source_urn,
              label: t.source_label,
            }
          : null,
        sourceUrn: t.source_urn,
        subtasks: pair(subBy, t.id),
        checklist: pair(checkBy, t.id),
        attachmentCount: pair(fileBy, t.id).total,
        commentCount: pair(talkBy, t.id).total,
        nextOccurrenceUrn: t.next_occurrence ? this.urns.task(t.next_occurrence) : null,
        createdAt: t.created_at.toISOString(),
        updatedAt: t.updated_at.toISOString(),
        completedAt: iso(t.completed_at),
        completedBy: t.completed_by,
        can: { edit: await lens.canEditTask(t), comment: true },
      });
    }
    return out;
  }

  async viewOne(task: TaskRow, lens: Lens): Promise<TaskJson> {
    return (await this.view([task], lens))[0];
  }

  /** The task with its checklist, attachments, links and sub-tasks (all the levels below it, flat). */
  async detail(lens: Lens, id: string): Promise<TaskJson> {
    const { task } = await this.load(lens, id);
    const base = await this.viewOne(task, lens);
    const q = (sql: string) => this.db.query<Record<string, unknown> & { added_at: Date }>(sql, [task.id]);
    const checklist = await q(
      'SELECT id, text, done, position FROM checklist_items WHERE task_id = $1 ORDER BY position, id',
    );
    const attachments = await q(
      'SELECT id, file_urn, added_by, added_at, share_warning FROM attachments WHERE task_id = $1 ORDER BY added_at',
    );
    const links = await q('SELECT id, urn, rel FROM task_links WHERE task_id = $1 ORDER BY urn');
    const { rows: below } = await this.db.query<TaskRow>(
      `WITH RECURSIVE sub AS (
         SELECT * FROM tasks WHERE parent_id = $1
         UNION ALL SELECT c.* FROM tasks c JOIN sub s ON c.parent_id = s.id)
       SELECT * FROM sub ORDER BY position, created_at`,
      [task.id],
    );
    return {
      ...base,
      checklistItems: checklist.rows,
      attachments: attachments.rows.map((a) => ({
        id: a.id,
        fileUrn: a.file_urn,
        addedBy: a.added_by,
        addedAt: a.added_at.toISOString(),
        shareWarning: a.share_warning,
      })),
      links: links.rows,
      subtaskList: await this.view(below, lens),
      comments: {
        backend: this.peers.enabled('chat') ? 'chat' : 'internal',
        threadUrn: task.chat_thread_urn,
      },
    };
  }

  // ---- reading lists ----

  /** SQL that keeps only what the caller may see: their projects, and the tasks they are on. */
  private visible(viewable: Set<string>, params: unknown[]): string {
    params.push([...viewable]);
    return `(t.project_id = ANY($${params.length}::uuid[]) OR t.created_by = $1 OR t.assignee_id = $1 OR ${WATCHING})`;
  }

  async list(lens: Lens, q: ListQuery): Promise<{ items: TaskJson[]; nextCursor: string | null }> {
    const params: unknown[] = [lens.userId];
    const where: string[] = [this.visible(await lens.viewable(), params)];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace(/\$\?/g, `$${params.length}`));
    };
    if (q.projectId) add('t.project_id = $?', UUID.test(q.projectId) ? q.projectId : newId());
    if (q.sectionId) add('t.section_id = $?', UUID.test(q.sectionId) ? q.sectionId : newId());
    if (q.assigneeId) add('t.assignee_id = $?', q.assigneeId);
    if (q.watcherId)
      add('EXISTS (SELECT 1 FROM task_watchers w2 WHERE w2.task_id = t.id AND w2.user_id = $?)', q.watcherId);
    const statuses = list(q.status);
    for (const s of statuses) if (!(STATUSES as readonly string[]).includes(s)) bad(`unknown status ${s}`);
    if (statuses.length) add('t.status = ANY($?::text[])', statuses);
    if (q.labelId)
      add(
        'EXISTS (SELECT 1 FROM task_labels tl WHERE tl.task_id = t.id AND tl.label_id::text = $?)',
        q.labelId,
      );
    if (q.priority) {
      if (!(PRIORITIES as readonly string[]).includes(q.priority)) bad('unknown priority');
      add('t.priority = $?', q.priority);
    }
    if (q.dueFrom) add('t.due_on >= $?', q.dueFrom);
    if (q.dueTo) add('t.due_on <= $?', q.dueTo);
    if (truthy(q.overdue)) add("t.due_on < $? AND t.status <> 'done'", this.clock.today());
    if (q.sourceApp) add('t.source_app = $?', q.sourceApp);
    if (q.sourceUrn) add('t.source_urn = $?', q.sourceUrn);
    if (q.linkedUrn)
      add(
        '(t.source_urn = $? OR EXISTS (SELECT 1 FROM task_links k WHERE k.task_id = t.id AND k.urn = $?))',
        q.linkedUrn,
      );
    if (q.parentId) add('t.parent_id = $?', UUID.test(q.parentId) ? q.parentId : newId());
    if (truthy(q.topLevel)) where.push('t.parent_id IS NULL');
    if (q.assigneeDisabled !== undefined) add('t.assignee_disabled = $?', truthy(q.assigneeDisabled));
    if (q.q?.trim()) add("(t.title ILIKE $? ESCAPE '\\' OR t.description ILIKE $? ESCAPE '\\')", like(q.q));
    const order =
      {
        position: 't.position, t.created_at',
        due: 't.due_on NULLS LAST, t.position',
        priority: "array_position(ARRAY['urgent','high','normal','low'], t.priority), t.due_on NULLS LAST",
        created: 't.created_at DESC',
        updated: 't.updated_at DESC',
      }[q.sort ?? 'position'] ?? bad('unknown sort');
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50));
    const offset = Math.max(0, Number(q.cursor ?? 0) || 0);
    params.push(limit + 1, offset);
    const { rows } = await this.db.query<TaskRow>(
      `SELECT t.*, ${WATCHING} AS watching FROM tasks t WHERE ${where.join(' AND ')}
       ORDER BY ${order}, t.id LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return {
      items: await this.view(rows.slice(0, limit), lens),
      nextCursor: rows.length > limit ? String(offset + limit) : null,
    };
  }

  /** "Mes tâches": what the caller has to do, grouped by when. */
  async mine(lens: Lens, q: { source?: string | string[]; projectId?: string; includeWatching?: string }) {
    const today = this.clock.today();
    const params: unknown[] = [lens.userId, today];
    const who = truthy(q.includeWatching) ? `(t.assignee_id = $1 OR ${WATCHING})` : 't.assignee_id = $1';
    const where = [who, 't.assignee_disabled = false'];
    const sources = list(q.source);
    if (sources.length) {
      params.push(sources.filter((s) => s !== 'manual'));
      where.push(
        `(t.source_app = ANY($${params.length}::text[])${sources.includes('manual') ? ' OR t.source_app IS NULL' : ''})`,
      );
    }
    if (q.projectId) {
      params.push(UUID.test(q.projectId) ? q.projectId : newId());
      where.push(`t.project_id = $${params.length}`);
    }
    const { rows } = await this.db.query<TaskRow>(
      `SELECT t.*, ${WATCHING} AS watching FROM tasks t
       WHERE ${where.join(' AND ')}
         AND (t.status <> 'done' OR (t.completed_at IS NOT NULL AND t.completed_at >= $2::date::timestamptz - interval '1 day'))
       ORDER BY t.due_on NULLS LAST, t.due_time NULLS LAST,
                array_position(ARRAY['urgent','high','normal','low'], t.priority), t.created_at`,
      params,
    );
    const json = await this.view(rows, lens);
    const group = (k: string) => json.filter((_t, i) => bucket(rows[i], today, this.clock) === k);
    const open = rows.filter((t) => t.status !== 'done');
    // `counts.bySource` ignores the source filter itself so the chips keep their numbers.
    const { rows: bySource } = await this.db.query<{ s: string; n: string }>(
      `SELECT coalesce(t.source_app, 'manual') AS s, count(*) AS n FROM tasks t
       WHERE ${who} AND t.assignee_disabled = false AND t.status <> 'done' GROUP BY 1`,
      [lens.userId],
    );
    return {
      overdue: group('overdue'),
      today: group('today'),
      upcoming: group('upcoming'),
      noDate: group('noDate'),
      doneToday: group('doneToday'),
      counts: {
        open: open.length,
        overdue: open.filter((t) => t.due_on !== null && t.due_on < today).length,
        bySource: Object.fromEntries(bySource.map((r) => [r.s, Number(r.n)])),
      },
    };
  }

  // ---- creating ----

  /** The next position at the end of a section (or of the sub-tasks of a task). */
  private async nextPosition(
    tx: Tx,
    projectId: string | null,
    sectionId: string | null,
    parentId: string | null,
  ) {
    const { rows } = await tx.query<{ p: number | null }>(
      `SELECT max(position) AS p FROM tasks WHERE project_id IS NOT DISTINCT FROM $1
         AND section_id IS NOT DISTINCT FROM $2 AND parent_id IS NOT DISTINCT FROM $3`,
      [projectId, sectionId, parentId],
    );
    return (rows[0].p ?? -1) + 1;
  }

  async activity(
    tx: Tx,
    taskId: string,
    actor: string,
    action: string,
    detail: Record<string, unknown> = {},
  ) {
    await tx.query(
      'INSERT INTO activity (id, task_id, actor_id, action, detail) VALUES ($1, $2, $3, $4, $5)',
      [newId(), taskId, actor, action, JSON.stringify(detail)],
    );
  }

  /**
   * Inserts one task and everything that comes with it, and writes its events. No right is checked here: the
   * callers did (an HTTP creation) or are the system (a template, a recurrence). The project, the section, the
   * labels and the parent must already be valid for each other.
   */
  async insert(
    tx: Tx,
    input: TaskInput,
    actor: string,
    fx: Effects,
    opts: {
      reason?: 'creation' | 'template';
      position?: number;
      project?: ProjectRow | null;
      recurrenceOf?: string;
      /** A copy of a task (a duplicated project) tells nobody: no `assigned` event. */
      quiet?: boolean;
    } = {},
  ): Promise<{ row: TaskRow; facts: Facts }> {
    const id = newId();
    const project = opts.project ?? null;
    const position =
      opts.position ??
      (await this.nextPosition(tx, project?.id ?? null, input.sectionId ?? null, input.parentId ?? null));
    const { rows } = await tx.query<TaskRow>(
      `INSERT INTO tasks (id, project_id, section_id, parent_id, title, description, status, priority, position, created_by,
         assignee_id, due_on, due_time, reminder, recurrence, source_app, source_urn, source_label, external_key, recurrence_of,
         completed_at, completed_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
         CASE WHEN $7 = 'done' THEN $21::timestamptz END, CASE WHEN $7 = 'done' THEN $10 END) RETURNING *`,
      [
        id,
        project?.id ?? null,
        input.sectionId ?? null,
        input.parentId ?? null,
        input.title,
        input.description ?? null,
        input.status ?? 'todo',
        input.priority ?? 'normal',
        position,
        actor,
        input.assigneeId ?? null,
        input.dueOn ?? null,
        input.dueTime ?? null,
        input.reminder ? JSON.stringify(input.reminder) : null,
        input.recurrence ? JSON.stringify(input.recurrence) : null,
        input.source?.app ?? null,
        input.source?.urn ?? null,
        input.source?.label ?? null,
        input.externalKey ?? null,
        opts.recurrenceOf ?? null,
        this.clock.now(),
      ],
    );
    const row = rows[0];
    const watchers = [...new Set(input.watcherIds ?? [])];
    for (const l of input.labelIds ?? [])
      await tx.query('INSERT INTO task_labels (task_id, label_id) VALUES ($1, $2)', [id, l]);
    for (const w of watchers)
      await tx.query('INSERT INTO task_watchers (task_id, user_id) VALUES ($1, $2)', [id, w]);
    let pos = 0;
    for (const text of input.checklist ?? [])
      await tx.query('INSERT INTO checklist_items (id, task_id, text, position) VALUES ($1, $2, $3, $4)', [
        newId(),
        id,
        text.trim(),
        pos++,
      ]);
    for (const file of input.attachments ?? [])
      await tx.query(
        'INSERT INTO attachments (id, task_id, file_urn, added_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
        [newId(), id, file, actor],
      );
    for (const urn of input.links ?? [])
      await tx.query('INSERT INTO task_links (id, task_id, urn) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [
        newId(),
        id,
        urn,
      ]);

    await this.activity(
      tx,
      id,
      actor,
      input.source ? 'created-from-source' : 'created',
      input.source ? { source: input.source.urn } : {},
    );
    const facts: Facts = { task: row, project, watchers, links: input.links, attachments: input.attachments };
    const parentUrn = input.parentId ? this.urns.task(input.parentId) : null;
    await this.emit.created(tx, facts, actor, { parentUrn });
    // The assignee is told, unless they made the task themselves.
    if (!opts.quiet && row.assignee_id && (row.assignee_id !== actor || opts.reason === 'template'))
      await this.emit.assigned(tx, facts, actor, null, opts.reason ?? 'creation');
    fx.write.push(...this.access.taskTuples(row, watchers));
    return { row, facts };
  }

  /** The source and links of a creation: the caller must be able to see each object, through its own app's card. */
  async mustView(urn: string, token: string | undefined, lens: Lens): Promise<void> {
    const p = parseUrn(urn);
    if (!p) bad('not a URN');
    if (p?.app === 'tasks') {
      if (!(await this.fga.canView(lens.userId, urn)))
        throw new ForbiddenException('you may not view that object');
      return;
    }
    // An app that is off (or unknown here) cannot answer: the reference is kept as it is.
    if (!p || !this.peers.enabled(p.app) || !this.peers.url(p.app)) return;
    const res = await this.peers.call(
      p.app,
      token,
      'GET',
      `/api/refs/describe?urn=${encodeURIComponent(urn)}`,
    );
    if (res.status === 404 || res.status === 403)
      throw new ForbiddenException('you may not view that object');
    if (res.status >= 400) throw new BadGatewayException(`${p.app} could not answer (${res.status})`);
  }

  /** Everything an HTTP creation needs checked before the insert. Returns the project it belongs to. */
  private async checkCreate(
    lens: Lens,
    input: TaskInput,
    token?: string,
  ): Promise<{ project: ProjectRow | null; input: TaskInput }> {
    let { projectId } = input;
    let sectionId = input.sectionId ?? null;
    let parent: TaskRow | null = null;
    if (input.parentId) {
      const { rows } = UUID.test(input.parentId)
        ? await this.db.query<TaskRow>('SELECT * FROM tasks WHERE id = $1', [input.parentId])
        : { rows: [] as TaskRow[] };
      parent = rows[0] ?? null;
      if (!parent) throw new NotFoundException('unknown parent task');
      // Two levels of sub-tasks at most: under a task, or under a sub-task, never under a sub-task of a sub-task.
      if (parent.parent_id) {
        const { rows: up } = await this.db.query<{ parent_id: string | null }>(
          'SELECT parent_id FROM tasks WHERE id = $1',
          [parent.parent_id],
        );
        if (up[0]?.parent_id) bad('a third level of sub-tasks is not allowed: two levels at most');
      }
      projectId = parent.project_id;
      sectionId = null;
    }
    const project = projectId ? await this.project(this.db, projectId) : null;
    if (projectId && !project) throw new NotFoundException('unknown project');
    if (project) {
      // An editor of the project, or whoever may edit the parent task (a sub-task is the parent's business).
      const mayEdit =
        (await lens.editable()).has(project.id) || (parent !== null && (await lens.canEditTask(parent)));
      if (!mayEdit) throw new ForbiddenException('not allowed');
      if (project.status === 'archived') throw new ConflictException('the project is archived');
    } else if (parent && !(await lens.canEditTask(parent))) throw new ForbiddenException('not allowed');
    if (sectionId) {
      const { rows } = UUID.test(sectionId)
        ? await this.db.query('SELECT 1 FROM sections WHERE id = $1 AND project_id IS NOT DISTINCT FROM $2', [
            sectionId,
            project?.id ?? null,
          ])
        : { rows: [] };
      if (!rows.length) bad('the section belongs to another project');
    }
    await this.checkLabels(input.labelIds, project?.id ?? null);
    if (input.dueTime && !input.dueOn) bad('a time needs a due date');
    if (input.source) await this.mustView(input.source.urn, token, lens);
    for (const urn of input.links ?? []) await this.mustView(urn, token, lens);
    return { project, input: { ...input, projectId: project?.id ?? null, sectionId } };
  }

  async checkLabels(labelIds: string[] | undefined, projectId: string | null): Promise<void> {
    if (!labelIds?.length) return;
    const { rows } = await this.db.query<{ id: string }>(
      'SELECT id FROM labels WHERE id = ANY($1::uuid[]) AND project_id IS NOT DISTINCT FROM $2',
      [labelIds.filter((l) => UUID.test(l)), projectId],
    );
    if (rows.length !== new Set(labelIds).size) bad('a label belongs to another project');
  }

  async create(lens: Lens, raw: TaskInput, token?: string): Promise<{ created: boolean; task: TaskJson }> {
    const first = await this.byExternalKey(lens, raw);
    if (first) return { created: false, task: first };
    const { project, input } = await this.checkCreate(lens, raw, token);
    // A task with no project is the caller's own, unless somebody else is named.
    if (!project && !input.parentId && input.assigneeId === undefined) input.assigneeId = lens.userId;
    const fx = new Effects();
    const { row } = await this.db.tx((tx) => this.insert(tx, input, lens.userId, fx, { project }));
    await this.access.apply(fx);
    return { created: true, task: await this.viewOne(row, lens) };
  }

  private async byExternalKey(lens: Lens, input: TaskInput): Promise<TaskJson | null> {
    if (!input.externalKey || !input.source) return null;
    const { rows } = await this.db.query<TaskRow>(
      `SELECT t.*, ${WATCHING} AS watching FROM tasks t WHERE t.source_urn = $2 AND t.external_key = $3`,
      [lens.userId, input.source.urn, input.externalKey],
    );
    const task = rows[0];
    if (!task) return null;
    if (!(await lens.canViewTask(task))) throw new ForbiddenException('not allowed');
    return this.viewOne(task, lens);
  }

  /** Up to 100 tasks, all or nothing: one invalid task refuses the batch and says which. */
  async createBatch(lens: Lens, inputs: TaskInput[], token?: string): Promise<TaskJson[]> {
    const checked: Array<{ project: ProjectRow | null; input: TaskInput; existing: TaskJson | null }> = [];
    for (const [i, raw] of inputs.entries()) {
      try {
        const existing = await this.byExternalKey(lens, raw);
        if (existing) checked.push({ project: null, input: raw, existing });
        else checked.push({ ...(await this.checkCreate(lens, raw, token)), existing: null });
      } catch (err) {
        if (err instanceof BadRequestException)
          throw new BadRequestException(
            `tasks[${i}]: ${(err.getResponse() as { message?: string }).message ?? err.message}`,
          );
        throw err;
      }
    }
    const fx = new Effects();
    const rows = await this.db.tx(async (tx) => {
      const out: Array<TaskRow | null> = [];
      for (const c of checked) {
        if (c.existing) out.push(null);
        else {
          if (!c.project && !c.input.parentId && c.input.assigneeId === undefined)
            c.input.assigneeId = lens.userId;
          out.push((await this.insert(tx, c.input, lens.userId, fx, { project: c.project })).row);
        }
      }
      return out;
    });
    await this.access.apply(fx);
    const result: TaskJson[] = [];
    for (const [i, r] of rows.entries())
      result.push(r ? await this.viewOne(r, lens) : (checked[i].existing as TaskJson));
    return result;
  }

  // ---- changing ----

  /** What a patch does to the logical status: `done` is a completion, leaving `done` a reopening. */
  private async setStatus(
    tx: Tx,
    f: Facts,
    status: Status,
    actor: string,
    fx: Effects,
  ): Promise<string | null> {
    const t = f.task;
    if (status === t.status) return null;
    await this.activity(
      tx,
      t.id,
      actor,
      status === 'done' ? 'completed' : t.status === 'done' ? 'reopened' : 'status-changed',
      {
        from: t.status,
        to: status,
      },
    );
    if (status !== 'done') {
      const { rows } = await tx.query<TaskRow>(
        'UPDATE tasks SET status = $2, completed_at = NULL, completed_by = NULL, updated_at = now() WHERE id = $1 RETURNING *',
        [t.id, status],
      );
      f.task = rows[0];
      return null;
    }
    // The completion time comes from the application clock, like "today": "done today" compares the two, and with
    // the database clock here a frozen test clock only agreed with it on the very day it was frozen at.
    const { rows } = await tx.query<TaskRow>(
      'UPDATE tasks SET status = $2, completed_at = $4, completed_by = $3, updated_at = now() WHERE id = $1 RETURNING *',
      [t.id, status, actor, this.clock.now()],
    );
    f.task = rows[0];
    const next = await this.nextOccurrence(tx, f, actor, fx);
    await this.emit.completed(tx, f, actor, next ? this.urns.task(next.id) : null);
    return next?.id ?? null;
  }

  /** A recurring task creates its next occurrence when it is completed, not before. */
  private async nextOccurrence(tx: Tx, f: Facts, actor: string, fx: Effects): Promise<TaskRow | null> {
    const t = f.task;
    if (!t.recurrence || f.project?.status === 'archived') return null;
    const due = nextDue(t.recurrence, t.due_on ?? this.clock.today());
    if (!due) return null;
    const { rows: labels } = await tx.query<{ label_id: string }>(
      'SELECT label_id FROM task_labels WHERE task_id = $1',
      [t.id],
    );
    const { rows: watchers } = await tx.query<{ user_id: string }>(
      'SELECT user_id FROM task_watchers WHERE task_id = $1',
      [t.id],
    );
    const { rows: items } = await tx.query<{ text: string }>(
      'SELECT text FROM checklist_items WHERE task_id = $1 ORDER BY position',
      [t.id],
    );
    const { rows: links } = await tx.query<{ urn: string }>('SELECT urn FROM task_links WHERE task_id = $1', [
      t.id,
    ]);
    const copy = await this.insert(
      tx,
      {
        title: t.title,
        description: t.description,
        priority: t.priority,
        assigneeId: t.assignee_id,
        dueOn: due,
        dueTime: t.due_time,
        reminder: t.reminder,
        recurrence: t.recurrence,
        labelIds: labels.map((l) => l.label_id),
        watcherIds: watchers.map((w) => w.user_id),
        projectId: t.project_id,
        sectionId: t.section_id,
        parentId: t.parent_id,
        source: t.source_urn
          ? { app: t.source_app as string, urn: t.source_urn, label: t.source_label }
          : null,
        checklist: items.map((i) => i.text),
        links: links.map((l) => l.urn),
      },
      actor,
      fx,
      { project: f.project, recurrenceOf: t.id },
    );
    await tx.query('UPDATE tasks SET next_occurrence = $2 WHERE id = $1', [t.id, copy.row.id]);
    f.task = { ...f.task, next_occurrence: copy.row.id };
    return copy.row;
  }

  async update(lens: Lens, id: string, patch: TaskPatch): Promise<TaskJson> {
    const { task, project } = await this.loadForEdit(lens, id);
    const fx = new Effects();
    // A move to another project: the caller must edit it, and its sections and labels must be its own.
    let target = project;
    if (patch.projectId !== undefined && patch.projectId !== task.project_id) {
      target = patch.projectId ? await this.project(this.db, patch.projectId) : null;
      if (patch.projectId && !target) throw new NotFoundException('unknown project');
      if (target && !(await lens.editable()).has(target.id)) throw new ForbiddenException('not allowed');
      if (target?.status === 'archived') throw new ConflictException('the project is archived');
      if (task.parent_id) bad('a sub-task stays with its parent task');
    }
    const moved = (target?.id ?? null) !== task.project_id;
    const sectionId = patch.sectionId !== undefined ? patch.sectionId : moved ? null : task.section_id;
    if (sectionId) {
      const { rows } = UUID.test(sectionId)
        ? await this.db.query('SELECT 1 FROM sections WHERE id = $1 AND project_id IS NOT DISTINCT FROM $2', [
            sectionId,
            target?.id ?? null,
          ])
        : { rows: [] };
      if (!rows.length) bad('the section belongs to another project');
    }
    await this.checkLabels(patch.labelIds, target?.id ?? null);
    const dueOn = patch.dueOn !== undefined ? patch.dueOn : task.due_on;
    const dueTime = patch.dueTime !== undefined ? patch.dueTime : patch.dueOn === null ? null : task.due_time;
    if (dueTime && !dueOn) bad('a time needs a due date');

    const row = await this.db.tx(async (tx) => {
      const f: Facts = { task, project: target };
      const changed: Array<'title' | 'status' | 'assignee' | 'project' | 'priority' | 'description'> = [];
      const sets: string[] = [];
      const vals: unknown[] = [task.id];
      const set = (col: string, v: unknown) => {
        vals.push(v);
        sets.push(`${col} = $${vals.length}`);
      };
      if (patch.title !== undefined && patch.title !== task.title) {
        set('title', patch.title);
        changed.push('title');
        await this.activity(tx, task.id, lens.userId, 'renamed', { from: task.title, to: patch.title });
      }
      if (patch.description !== undefined && patch.description !== task.description) {
        set('description', patch.description);
        changed.push('description');
      }
      if (patch.priority !== undefined && patch.priority !== task.priority) {
        set('priority', patch.priority);
        changed.push('priority');
        await this.activity(tx, task.id, lens.userId, 'priority-changed', {
          from: task.priority,
          to: patch.priority,
        });
      }
      if (patch.reminder !== undefined)
        set('reminder', patch.reminder ? JSON.stringify(patch.reminder) : null);
      if (patch.recurrence !== undefined)
        set('recurrence', patch.recurrence ? JSON.stringify(patch.recurrence) : null);
      const dueChanged = dueOn !== task.due_on || dueTime !== task.due_time;
      if (dueChanged) {
        set('due_on', dueOn);
        set('due_time', dueTime);
        set('reminded_for', null);
        await this.activity(tx, task.id, lens.userId, 'due-changed', { from: task.due_on, to: dueOn });
      }
      const assigneeChanged = patch.assigneeId !== undefined && patch.assigneeId !== task.assignee_id;
      if (assigneeChanged) {
        set('assignee_id', patch.assigneeId);
        set('assignee_disabled', false);
        set('reminded_for', null);
        await this.activity(tx, task.id, lens.userId, 'assigned', {
          from: task.assignee_id,
          to: patch.assigneeId,
        });
      }
      if (moved) {
        set('project_id', target?.id ?? null);
        changed.push('project');
        await this.activity(tx, task.id, lens.userId, 'moved', {
          from: task.project_id,
          to: target?.id ?? null,
        });
      }
      if (sectionId !== task.section_id || moved) {
        set('section_id', sectionId);
        if (!moved && sectionId !== task.section_id)
          await this.activity(tx, task.id, lens.userId, 'moved', { section: sectionId });
      }
      if (patch.position !== undefined || sectionId !== task.section_id || moved) {
        const position =
          patch.position ?? (await this.nextPosition(tx, target?.id ?? null, sectionId, task.parent_id));
        await tx.query(
          `UPDATE tasks SET position = position + 1 WHERE project_id IS NOT DISTINCT FROM $1 AND section_id IS NOT DISTINCT FROM $2
             AND parent_id IS NOT DISTINCT FROM $3 AND id <> $4 AND position >= $5`,
          [target?.id ?? null, sectionId, task.parent_id, task.id, position],
        );
        set('position', position);
      }
      if (sets.length) {
        sets.push('updated_at = now()');
        const { rows } = await tx.query<TaskRow>(
          `UPDATE tasks SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
          vals,
        );
        f.task = { ...rows[0], watching: task.watching };
      }
      if (moved) {
        // Sub-tasks follow their parent; its labels belong to the old project and go.
        await tx.query('UPDATE tasks SET project_id = $2, section_id = NULL WHERE parent_id = $1', [
          task.id,
          target?.id ?? null,
        ]);
        if (patch.labelIds === undefined)
          await tx.query('DELETE FROM task_labels WHERE task_id = $1', [task.id]);
      }
      if (patch.labelIds !== undefined) {
        await tx.query('DELETE FROM task_labels WHERE task_id = $1', [task.id]);
        for (const l of new Set(patch.labelIds))
          await tx.query('INSERT INTO task_labels (task_id, label_id) VALUES ($1, $2)', [task.id, l]);
      }
      const oldWatchers = (
        await tx.query<{ user_id: string }>('SELECT user_id FROM task_watchers WHERE task_id = $1', [task.id])
      ).rows.map((w) => w.user_id);
      let watchers = oldWatchers;
      if (patch.watcherIds !== undefined) {
        watchers = [...new Set(patch.watcherIds)];
        await tx.query('DELETE FROM task_watchers WHERE task_id = $1', [task.id]);
        for (const w of watchers)
          await tx.query('INSERT INTO task_watchers (task_id, user_id) VALUES ($1, $2)', [task.id, w]);
        for (const w of watchers.filter((x) => !oldWatchers.includes(x)))
          await this.activity(tx, task.id, lens.userId, 'watcher-added', { userId: w });
        for (const w of oldWatchers.filter((x) => !watchers.includes(x)))
          await this.activity(tx, task.id, lens.userId, 'watcher-removed', { userId: w });
      }
      f.watchers = watchers;

      // The events: the assignee, the date, then the rest; a status change is a completion or an update.
      if (assigneeChanged) await this.emit.assigned(tx, f, lens.userId, task.assignee_id, 'manual');
      if (dueChanged) await this.emit.dueChanged(tx, f, lens.userId, task.due_on);
      if (patch.status !== undefined && patch.status !== task.status) {
        await this.setStatus(tx, f, patch.status, lens.userId, fx);
        changed.push('status');
      }
      const newMentions = changed.includes('description')
        ? this.emit
            .mentions(f.task.description)
            .filter((m) => !this.emit.mentions(task.description).includes(m))
        : [];
      if (assigneeChanged) changed.push('assignee');
      // `assignee` rides on its own event; `changed` lists what the update event is about.
      await this.emit.updated(
        tx,
        f,
        lens.userId,
        changed.filter((c) => c !== 'assignee'),
        newMentions,
      );

      const before = this.access.taskTuples(task, oldWatchers);
      const after = this.access.taskTuples(f.task, watchers);
      const key = (t: Tuple) => `${t.user}#${t.relation}#${t.object}`;
      fx.remove.push(...before.filter((t) => !after.some((a) => key(a) === key(t))));
      fx.write.push(...after.filter((t) => !before.some((b) => key(b) === key(t))));
      return f.task;
    });
    await this.access.apply(fx);
    return this.viewOne(row, lens);
  }

  async complete(lens: Lens, id: string): Promise<TaskJson> {
    const { task, project } = await this.loadForEdit(lens, id);
    if (task.status === 'done') return this.viewOne(task, lens);
    const fx = new Effects();
    const row = await this.db.tx(async (tx) => {
      const f: Facts = { task, project };
      await this.setStatus(tx, f, 'done', lens.userId, fx);
      await this.emit.updated(tx, f, lens.userId, ['status']);
      return f.task;
    });
    await this.access.apply(fx);
    return this.viewOne(row, lens);
  }

  async reopen(lens: Lens, id: string): Promise<TaskJson> {
    const { task, project } = await this.loadForEdit(lens, id);
    if (task.status !== 'done') return this.viewOne(task, lens);
    const row = await this.db.tx(async (tx) => {
      const f: Facts = { task, project };
      await this.setStatus(tx, f, 'todo', lens.userId, new Effects());
      await this.emit.updated(tx, f, lens.userId, ['status']);
      return f.task;
    });
    return this.viewOne(row, lens);
  }

  // ---- deleting ----

  async remove(lens: Lens, id: string): Promise<void> {
    const { task, project } = await this.load(lens, id);
    if (!(await lens.canDeleteTask(task))) throw new ForbiddenException('not allowed');
    if (project?.status === 'archived') throw new ConflictException('the project is archived');
    const fx = new Effects();
    await this.db.tx(async (tx) => {
      await this.deleteTasks(tx, [task.id], lens.userId, fx);
      await tx.query('INSERT INTO audit (id, type, actor_id, subject, detail) VALUES ($1, $2, $3, $4, $5)', [
        newId(),
        'task.deleted',
        lens.userId,
        this.urns.task(task.id),
        JSON.stringify({ title: task.title, projectId: task.project_id }),
      ]);
    });
    await this.access.apply(fx);
  }

  /** Deletes tasks with every sub-task below them, announcing each deletion. The foreign keys remove the rest. */
  async deleteTasks(tx: Tx, ids: string[], actor: string, fx: Effects): Promise<void> {
    const { rows } = await tx.query<TaskRow>(
      `WITH RECURSIVE sub AS (
         SELECT * FROM tasks WHERE id = ANY($1::uuid[])
         UNION SELECT c.* FROM tasks c JOIN sub s ON c.parent_id = s.id)
       SELECT * FROM sub`,
      [ids],
    );
    for (const t of rows) {
      const { rows: w } = await tx.query<{ user_id: string }>(
        'SELECT user_id FROM task_watchers WHERE task_id = $1',
        [t.id],
      );
      fx.remove.push(
        ...this.access.taskTuples(
          t,
          w.map((x) => x.user_id),
        ),
      );
      await this.outbox.addDeleted(tx, this.urns.task(t.id), actor);
    }
    await tx.query('DELETE FROM tasks WHERE id = ANY($1::uuid[])', [ids]);
  }
}

/** Which group of "Mes tâches" a task belongs to. */
function bucket(t: TaskRow, today: string, clock: Clock): string {
  if (t.status === 'done')
    return t.completed_at && clock.dayOf(t.completed_at) === today ? 'doneToday' : 'none';
  if (t.due_on === null) return 'noDate';
  if (t.due_on < today) return 'overdue';
  return t.due_on === today ? 'today' : 'upcoming';
}

/** A search word as an ILIKE pattern, `%` and `_` taken literally. */
export const like = (s: string): string => `%${s.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

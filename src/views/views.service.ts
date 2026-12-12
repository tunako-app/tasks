import { ForbiddenException, Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import type { Lens } from '../access';
import { PRIORITIES, STATUSES, UUID } from '../model';
import { asBody, bad, bool, date, newId, oneOf, str, strings } from '../util';

interface ViewRow {
  id: string;
  owner_id: string;
  name: string;
  scope: 'personal' | 'project';
  project_id: string | null;
  layout: string | null;
  group_by: string | null;
  sort_by: string | null;
  filter: Record<string, unknown>;
}

const json = (v: ViewRow) => ({
  id: v.id,
  ownerId: v.owner_id,
  name: v.name,
  scope: v.scope,
  ...(v.project_id ? { projectId: v.project_id } : {}),
  ...(v.layout ? { layout: v.layout } : {}),
  ...(v.group_by ? { groupBy: v.group_by } : {}),
  ...(v.sort_by ? { sortBy: v.sort_by } : {}),
  filter: v.filter,
});

/** A saved view is a filter (and a layout) kept for oneself, or shared with whoever views a project. */
@Injectable()
export class ViewsService {
  constructor(private readonly db: Db) {}

  async list(lens: Lens, projectId?: string) {
    const { rows } = await this.db.query<ViewRow>(
      `SELECT * FROM views WHERE ($2::uuid IS NULL OR project_id = $2)
         AND ((scope = 'personal' AND owner_id = $1) OR (scope = 'project' AND project_id = ANY($3::uuid[])))
       ORDER BY lower(name)`,
      [lens.userId, projectId && UUID.test(projectId) ? projectId : null, [...(await lens.viewable())]],
    );
    return rows.map(json);
  }

  private read(raw: unknown) {
    const b = asBody(raw);
    const f = asBody(b.filter ?? bad('filter is required'));
    const status = strings(f, 'status');
    for (const s of status ?? [])
      if (!(STATUSES as readonly string[]).includes(s)) bad(`unknown status ${s}`);
    const filter = {
      ...(str(f, 'assigneeId') ? { assigneeId: str(f, 'assigneeId') } : {}),
      ...(status ? { status } : {}),
      ...(str(f, 'labelId') ? { labelId: str(f, 'labelId') } : {}),
      ...(oneOf(f, 'priority', PRIORITIES) ? { priority: oneOf(f, 'priority', PRIORITIES) } : {}),
      ...(date(f, 'dueFrom') ? { dueFrom: date(f, 'dueFrom') } : {}),
      ...(date(f, 'dueTo') ? { dueTo: date(f, 'dueTo') } : {}),
      ...(bool(f, 'overdue') !== undefined ? { overdue: bool(f, 'overdue') } : {}),
      ...(str(f, 'sourceApp') ? { sourceApp: str(f, 'sourceApp') } : {}),
      ...(str(f, 'q') ? { q: str(f, 'q') } : {}),
    };
    return {
      name: str(b, 'name', true) as string,
      scope: oneOf(b, 'scope', ['personal', 'project'] as const, true) as 'personal' | 'project',
      projectId: str(b, 'projectId') ?? null,
      layout: oneOf(b, 'layout', ['list', 'board', 'calendar'] as const) ?? null,
      groupBy: oneOf(b, 'groupBy', ['status', 'section', 'assignee', 'none'] as const) ?? null,
      sortBy: oneOf(b, 'sortBy', ['position', 'due', 'priority'] as const) ?? null,
      filter,
    };
  }

  private async mayShare(lens: Lens, projectId: string | null): Promise<void> {
    if (!projectId || !UUID.test(projectId)) bad('a shared view needs a projectId');
    if (!(await lens.editable()).has(projectId as string))
      throw new ForbiddenException('not allowed to share on that project');
  }

  async create(lens: Lens, raw: unknown) {
    const v = this.read(raw);
    if (v.scope === 'project') await this.mayShare(lens, v.projectId);
    const id = newId();
    await this.db.query(
      'INSERT INTO views (id, owner_id, name, scope, project_id, layout, group_by, sort_by, filter) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [
        id,
        lens.userId,
        v.name,
        v.scope,
        v.scope === 'project' ? v.projectId : null,
        v.layout,
        v.groupBy,
        v.sortBy,
        JSON.stringify(v.filter),
      ],
    );
    return (await this.list(lens)).find((x) => x.id === id);
  }

  private async own(lens: Lens, id: string): Promise<ViewRow> {
    const { rows } = UUID.test(id)
      ? await this.db.query<ViewRow>('SELECT * FROM views WHERE id = $1', [id])
      : { rows: [] };
    if (!rows[0] || rows[0].owner_id !== lens.userId)
      throw new ForbiddenException('not the owner of the view');
    return rows[0];
  }

  async update(lens: Lens, id: string, raw: unknown) {
    await this.own(lens, id);
    const v = this.read(raw);
    if (v.scope === 'project') await this.mayShare(lens, v.projectId);
    await this.db.query(
      'UPDATE views SET name=$2, scope=$3, project_id=$4, layout=$5, group_by=$6, sort_by=$7, filter=$8 WHERE id = $1',
      [
        id,
        v.name,
        v.scope,
        v.scope === 'project' ? v.projectId : null,
        v.layout,
        v.groupBy,
        v.sortBy,
        JSON.stringify(v.filter),
      ],
    );
    return (await this.list(lens)).find((x) => x.id === id);
  }

  async remove(lens: Lens, id: string): Promise<void> {
    await this.own(lens, id);
    await this.db.query('DELETE FROM views WHERE id = $1', [id]);
  }
}

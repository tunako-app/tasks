import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Db, Outbox } from '@tunako/nest';
import { Access, Effects, type Lens, type Member } from '../access';
import { SettingsService } from '../admin/settings.service';
import { Clock } from '../clock';
import {
  KINDS,
  type Kind,
  type ProjectRow,
  ROLES,
  STATUSES,
  statusNames,
  type TaskRow,
  type Tx,
} from '../model';
import { TasksService } from '../tasks/tasks.service';
import { type TemplateRow, TemplatesService } from '../templates/templates.service';
import { Urns } from '../urns';
import { asBody, bad, bool, date, newId, oneOf, type Queryable, str } from '../util';
import { ProjectLinks } from './links.service';

export type ProjectJson = Record<string, unknown>;

/** A project to make: the template's tasks are already expanded into dates and assignees. */
export interface ProjectSpec {
  id?: string;
  name: string;
  description?: string | null;
  color?: string | null;
  kind: Kind;
  ownerId: string;
  startDate?: string | null;
  endDate?: string | null;
  visibleToAll?: boolean;
  members?: Member[];
  templateId?: string | null;
  sourceUrn?: string | null;
  purpose?: 'arrival' | 'departure' | null;
  driveFolderUrn?: string | null;
  chatChannelUrn?: string | null;
  sections?: string[];
  labels?: Array<{ name: string; color: string }>;
  tasks?: Array<{
    title: string;
    description?: string | null;
    sectionName: string | null;
    dueOn: string | null;
    assigneeId: string | null;
    priority?: TaskRow['priority'];
    labels?: string[];
    checklist?: string[];
  }>;
}

const COLORS = /^#[0-9a-fA-F]{6}$/;
/**
 * Projects, team lists and personal lists. Creation is one transaction (the project, its roles, its sections,
 * its labels, the tasks of a template, the events) and the OpenFGA tuples written right after it.
 */
@Injectable()
export class ProjectsService {
  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly settings: SettingsService,
    private readonly tasks: TasksService,
    private readonly templates: TemplatesService,
    private readonly links: ProjectLinks,
    private readonly urns: Urns,
    private readonly clock: Clock,
  ) {}

  // ---- reading ----

  async find(id: string): Promise<ProjectRow | null> {
    return this.tasks.project(this.db, id);
  }

  /** The project when the caller may view it; the same 403 whether or not it exists. */
  async viewable(lens: Lens, id: string): Promise<ProjectRow> {
    const p = await this.find(id);
    if (!p || !(await lens.viewable()).has(p.id)) throw new ForbiddenException('not allowed');
    return p;
  }

  /** The project for a change: `owner` or `editor` of it, and not archived. */
  async forChange(lens: Lens, id: string, need: 'owner' | 'editor'): Promise<ProjectRow> {
    const p = await this.viewable(lens, id);
    const ok = need === 'owner' ? (await lens.owned()).has(p.id) : (await lens.editable()).has(p.id);
    if (!ok) throw new ForbiddenException('not allowed');
    if (p.status === 'archived') throw new ConflictException('the project is archived');
    return p;
  }

  async view(rows: ProjectRow[], lens: Lens, full = false): Promise<ProjectJson[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((p) => p.id);
    const today = this.clock.today();
    const q = <T extends object>(sql: string, params: unknown[] = [ids]) =>
      this.db.query<T>(sql, params).then((r) => r.rows);
    const stats = new Map(
      (
        await q<{ project_id: string; total: string; done: string; overdue: string; next: string | null }>(
          `SELECT project_id, count(*) AS total, count(*) FILTER (WHERE status = 'done') AS done,
             count(*) FILTER (WHERE status <> 'done' AND due_on < $2) AS overdue,
             min(due_on) FILTER (WHERE status <> 'done') AS next
           FROM tasks WHERE project_id = ANY($1) AND parent_id IS NULL GROUP BY project_id`,
          [ids, today],
        )
      ).map((r) => [r.project_id, r]),
    );
    const members = await q<{ project_id: string; subject_type: string; subject_id: string; role: string }>(
      `SELECT project_id, subject_type, subject_id, role FROM project_members WHERE project_id = ANY($1)
       ORDER BY array_position(ARRAY['owner','editor','reader'], role), subject_id`,
    );
    const sections = full
      ? await q<{
          id: string;
          project_id: string;
          name: string;
          position: number;
          task_count: string;
          done_count: string;
        }>(
          `SELECT s.id, s.project_id, s.name, s.position,
         (SELECT count(*) FROM tasks t WHERE t.section_id = s.id AND t.parent_id IS NULL) AS task_count,
         (SELECT count(*) FROM tasks t WHERE t.section_id = s.id AND t.parent_id IS NULL AND t.status = 'done') AS done_count
       FROM sections s WHERE s.project_id = ANY($1) ORDER BY s.position, s.name`,
        )
      : [];
    const labels = full
      ? await q<{ id: string; project_id: string; name: string; color: string }>(
          'SELECT id, project_id, name, color FROM labels WHERE project_id = ANY($1) ORDER BY lower(name)',
        )
      : [];
    const retention = (await this.settings.get()).archiveRetentionMonths;
    const out: ProjectJson[] = [];
    for (const p of rows) {
      const s = stats.get(p.id);
      const mine = members.filter((m) => m.project_id === p.id);
      out.push({
        id: p.id,
        urn: this.urns.project(p.id),
        name: p.name,
        description: p.description,
        color: p.color,
        kind: p.kind,
        status: p.status,
        ownerId: p.owner_id,
        startDate: p.start_date,
        endDate: p.end_date,
        role: (await lens.role(p.id)) ?? 'reader',
        visibleToAll: p.visible_to_all,
        statusNames: statusNames(p),
        wipLimits: p.wip_limits,
        ...(full
          ? {
              sections: sections
                .filter((x) => x.project_id === p.id)
                .map((x) => ({
                  id: x.id,
                  projectId: x.project_id,
                  name: x.name,
                  position: x.position,
                  taskCount: Number(x.task_count),
                  doneCount: Number(x.done_count),
                })),
              labels: labels
                .filter((l) => l.project_id === p.id)
                .map((l) => ({ id: l.id, projectId: l.project_id, name: l.name, color: l.color })),
            }
          : {}),
        driveFolderUrn: p.drive_folder_urn,
        chatChannelUrn: p.chat_channel_urn,
        // Not in the contract yet: the link to the channel shows "archivé" (see `chat.channel.archived`).
        chatChannelArchived: p.chat_channel_archived,
        templateId: p.template_id,
        sourceUrn: p.source_urn,
        progress: {
          total: Number(s?.total ?? 0),
          done: Number(s?.done ?? 0),
          overdue: Number(s?.overdue ?? 0),
        },
        nextDueOn: s?.next ?? null,
        memberPreview: [
          ...new Set(mine.filter((m) => m.subject_type === 'user').map((m) => m.subject_id)),
        ].slice(0, 5),
        memberCount: mine.length,
        purgeAt:
          p.status === 'archived' && p.archived_at && retention !== null
            ? new Date(new Date(p.archived_at).setMonth(p.archived_at.getMonth() + retention)).toISOString()
            : null,
        createdAt: p.created_at.toISOString(),
      });
    }
    return out;
  }

  async get(lens: Lens, id: string): Promise<ProjectJson> {
    return (await this.view([await this.viewable(lens, id)], lens, true))[0];
  }

  async list(lens: Lens, q: { status?: string; kind?: string; q?: string; limit?: string; cursor?: string }) {
    const status =
      oneOf(q as Record<string, unknown>, 'status', ['active', 'paused', 'done', 'archived'] as const) ??
      'active';
    const kind = oneOf(q as Record<string, unknown>, 'kind', KINDS);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 50) || 50));
    const offset = Math.max(0, Number(q.cursor ?? 0) || 0);
    const { rows } = await this.db.query<ProjectRow>(
      `SELECT * FROM projects WHERE id = ANY($1::uuid[]) AND status = $2 AND ($3::text IS NULL OR kind = $3)
         AND ($4::text IS NULL OR name ILIKE $4 ESCAPE '\\') ORDER BY lower(name), id LIMIT $5 OFFSET $6`,
      [
        [...(await lens.viewable())],
        status,
        kind ?? null,
        q.q ? `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null,
        limit + 1,
        offset,
      ],
    );
    return {
      items: await this.view(rows.slice(0, limit), lens),
      nextCursor: rows.length > limit ? String(offset + limit) : null,
    };
  }

  // ---- creating ----

  /** Makes the project, its grants, sections, labels and tasks, and announces it. Rights are the caller's business. */
  async insert(tx: Tx, fx: Effects, spec: ProjectSpec, actor: string): Promise<ProjectRow> {
    const id = spec.id ?? newId();
    const visible = spec.kind !== 'personal' && !!spec.visibleToAll;
    const { rows } = await tx.query<ProjectRow>(
      `INSERT INTO projects (id, name, description, color, kind, owner_id, start_date, end_date, visible_to_all,
         drive_folder_urn, chat_channel_urn, template_id, source_urn, purpose, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [
        id,
        spec.name,
        spec.description ?? null,
        spec.color ?? null,
        spec.kind,
        spec.ownerId,
        spec.startDate ?? null,
        spec.endDate ?? null,
        visible,
        spec.driveFolderUrn ?? null,
        spec.chatChannelUrn ?? null,
        spec.templateId ?? null,
        spec.sourceUrn ?? null,
        spec.purpose ?? null,
        actor,
      ],
    );
    const project = rows[0];
    // The owner first: when the same person is listed again, the owner role stands.
    const grants = new Map<string, Member>();
    for (const m of [
      { subjectType: 'user', subjectId: spec.ownerId, role: 'owner' } as Member,
      ...(spec.members ?? []),
    ]) {
      const key = `${m.subjectType}:${m.subjectId}`;
      if (!grants.has(key)) grants.set(key, m);
    }
    if (spec.kind !== 'personal')
      for (const m of grants.values()) {
        await tx.query(
          'INSERT INTO project_members (project_id, subject_type, subject_id, role) VALUES ($1,$2,$3,$4)',
          [id, m.subjectType, m.subjectId, m.role],
        );
        fx.write.push(this.access.memberTuple(id, m));
      }
    else fx.write.push(this.access.memberTuple(id, grants.get(`user:${spec.ownerId}`) as Member));
    if (visible) fx.write.push(this.access.visibleTuple(id));

    const sectionIds = new Map<string, string>();
    const names = [
      ...new Set([
        ...(spec.sections ?? []),
        ...((spec.tasks ?? []).map((t) => t.sectionName).filter(Boolean) as string[]),
      ]),
    ];
    for (const [i, name] of names.entries()) {
      const sid = newId();
      sectionIds.set(name, sid);
      await tx.query('INSERT INTO sections (id, project_id, name, position) VALUES ($1,$2,$3,$4)', [
        sid,
        id,
        name,
        i,
      ]);
    }
    const labelIds = new Map<string, string>();
    const labelDefs = [...(spec.labels ?? [])];
    for (const name of new Set((spec.tasks ?? []).flatMap((t) => t.labels ?? [])))
      if (!labelDefs.some((l) => l.name.toLowerCase() === name.toLowerCase()))
        labelDefs.push({ name, color: '#6b7280' });
    for (const l of labelDefs) {
      const lid = newId();
      labelIds.set(l.name.toLowerCase(), lid);
      await tx.query(
        'INSERT INTO labels (id, project_id, name, color) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [lid, id, l.name, l.color],
      );
    }
    // The project is announced BEFORE its tasks: a consumer that builds something from the project (Notes makes the
    // arrival checklist page of it) must know it when the task events that fill it arrive, in the order they were
    // written. Announced after, every line was lost and the page stayed empty.
    if (spec.kind !== 'personal') {
      const urn = this.urns.project(id);
      await this.outbox.add(
        tx,
        'app.tunako.tasks.project.created',
        urn,
        {
          projectUrn: urn,
          name: spec.name,
          kind: spec.kind as 'project' | 'team',
          ownerId: spec.ownerId,
          templateId: spec.templateId ?? null,
          driveFolderUrn: spec.driveFolderUrn ?? null,
          chatChannelUrn: spec.chatChannelUrn ?? null,
          sourceUrn: spec.sourceUrn ?? null,
          purpose: spec.purpose ?? null,
          refs: spec.sourceUrn ? [{ urn: spec.sourceUrn, rel: 'source' }] : [],
        },
        actor,
      );
      await this.outbox.add(
        tx,
        'app.tunako.tasks.project.members.changed',
        urn,
        {
          projectUrn: urn,
          grants: this.grantsOf([...grants.values()], visible),
          previousGrants: [],
          refs: [],
        },
        actor,
      );
    }
    for (const t of spec.tasks ?? []) {
      await this.tasks.insert(
        tx,
        {
          title: t.title,
          description: t.description,
          priority: t.priority,
          assigneeId: t.assigneeId,
          dueOn: t.dueOn,
          sectionId: t.sectionName ? (sectionIds.get(t.sectionName) as string) : null,
          labelIds: (t.labels ?? []).map((n) => labelIds.get(n.toLowerCase()) as string),
          checklist: t.checklist,
        },
        actor,
        fx,
        { project, reason: 'template' },
      );
    }
    return project;
  }

  /** What `members.changed` carries: the people and groups, and the organization when the project is open to all. */
  grantsOf(members: Member[], visibleToAll: boolean) {
    return [
      ...members,
      ...(visibleToAll
        ? [
            {
              subjectType: 'organization' as const,
              subjectId: this.access.org.slice('organization:'.length),
              role: 'reader' as const,
            },
          ]
        : []),
    ];
  }

  private readMembers(v: unknown): Member[] {
    if (v === undefined) return [];
    if (!Array.isArray(v)) return bad('members must be a list');
    return v.map((x) => {
      const m = asBody(x);
      return {
        subjectType: oneOf(m, 'subjectType', ['user', 'team'] as const, true) as 'user' | 'team',
        subjectId: str(m, 'subjectId', true) as string,
        role: oneOf(m, 'role', ROLES, true) as Member['role'],
      };
    });
  }

  async create(lens: Lens, raw: unknown, token?: string): Promise<ProjectJson> {
    const b = asBody(raw);
    const kind = oneOf(b, 'kind', KINDS) ?? 'project';
    if (kind !== 'personal' && !(await this.settings.mayCreateProject(lens)))
      throw new ForbiddenException('you may not create projects');
    const color = str(b, 'color');
    if (color && !COLORS.test(color) && !/^[a-z]{3,12}$/.test(color)) bad('color is a #rrggbb colour');
    const startDate = date(b, 'startDate');
    const endDate = date(b, 'endDate');
    if (startDate && endDate && endDate < startDate) bad('endDate is before startDate');
    const owner = str(b, 'ownerId') ?? lens.userId;
    const members = this.readMembers(b.members);
    // Somebody else owns it: the creator stays on it as an editor.
    if (owner !== lens.userId && kind !== 'personal')
      members.push({ subjectType: 'user', subjectId: lens.userId, role: 'editor' });
    const settings = await this.settings.get();
    const id = newId();
    let spec: ProjectSpec = {
      id,
      name: str(b, 'name', true) as string,
      description: str(b, 'description') ?? null,
      color: color ?? null,
      kind,
      ownerId: kind === 'personal' ? lens.userId : owner,
      startDate: startDate ?? null,
      endDate: endDate ?? null,
      visibleToAll: bool(b, 'visibleToAll') ?? settings.projectVisibility === 'everyone',
      members: kind === 'personal' ? [] : members,
      sourceUrn: str(b, 'sourceUrn') ?? null,
      purpose: (oneOf(b, 'purpose', ['arrival', 'departure'] as const) ?? null) as
        | 'arrival'
        | 'departure'
        | null,
    };
    if ((spec.name as string).length > 120) bad('name is at most 120 characters');
    if (b.templateId) spec = await this.fromTemplate(lens, spec, str(b, 'templateId', true) as string, b);
    const warnings: string[] = [];
    if (kind !== 'personal') {
      const made = await this.links.create(
        { name: spec.name, id, members: spec.members ?? [], ownerId: spec.ownerId },
        { drive: bool(b, 'createDriveFolder') === true, chat: bool(b, 'createChatChannel') === true },
        token,
      );
      spec.driveFolderUrn = made.driveFolderUrn;
      spec.chatChannelUrn = made.chatChannelUrn;
      warnings.push(...made.warnings);
    }
    const fx = new Effects();
    try {
      await this.db.tx((tx) => this.insert(tx, fx, spec, lens.userId));
    } catch (err) {
      if ((err as { code?: string }).code === '23505')
        throw new ConflictException('a project already exists for this record');
      throw err;
    }
    fx.write.push(...this.links.tuples(id, spec));
    await this.access.apply(fx);
    lens.refresh();
    if (spec.templateId) await this.templates.markUsed(spec.templateId);
    const project = (await this.get(lens, id)) as ProjectJson;
    return warnings.length ? { ...project, warnings } : project;
  }

  /** Sections, labels and tasks from a template, dates counted from the reference date and roles resolved. */
  private async fromTemplate(
    lens: Lens,
    spec: ProjectSpec,
    templateId: string,
    b: Record<string, unknown>,
  ): Promise<ProjectSpec> {
    const t: TemplateRow = await this.templates.forUse(lens, templateId);
    const anchorDate =
      str(b, 'anchorDate') ?? (t.anchor === 'start' ? (spec.startDate ?? undefined) : undefined);
    if (!anchorDate) bad('this template needs its reference date (startDate or anchorDate)');
    const roles = await this.templates.resolveRoles(t.body, {
      given: (b.roles as Record<string, string> | undefined) ?? {},
      subjectUserId: spec.sourceUrn ? null : lens.userId,
    });
    const needed = [...new Set(t.body.tasks.map((x) => x.roleKey).filter(Boolean))];
    const missing = needed.filter((k) => !roles.get(k as string));
    if (missing.length) bad(`these roles cannot be resolved: ${missing.join(', ')}`);
    const expanded = await this.templates.expand(t.body, anchorDate as string, roles);
    return {
      ...spec,
      templateId: t.id,
      sections: t.body.sections,
      labels: t.body.labels,
      tasks: expanded.map((e) => ({
        title: e.title,
        description: e.task.description,
        sectionName: e.sectionName,
        dueOn: e.dueOn,
        assigneeId: e.assigneeId,
        priority: e.task.priority,
        labels: e.task.labels,
        checklist: e.task.checklist,
      })),
    };
  }

  // ---- changing ----

  async update(lens: Lens, id: string, raw: unknown): Promise<ProjectJson> {
    const p = await this.forChange(lens, id, 'owner');
    const b = asBody(raw);
    const settings = await this.settings.get();
    const sets: string[] = [];
    const vals: unknown[] = [id];
    const set = (col: string, v: unknown) => {
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    };
    if ('name' in b) {
      const name = str(b, 'name', true) as string;
      if (name.length > 120) bad('name is at most 120 characters');
      set('name', name);
    }
    if ('description' in b) set('description', b.description === null ? null : (str(b, 'description') ?? ''));
    if ('color' in b) {
      const c = str(b, 'color');
      if (c && !COLORS.test(c) && !/^[a-z]{3,12}$/.test(c)) bad('color is a #rrggbb colour');
      set('color', c ?? null);
    }
    if ('status' in b) set('status', oneOf(b, 'status', ['active', 'paused', 'done'] as const, true));
    if ('startDate' in b) set('start_date', b.startDate === null ? null : date(b, 'startDate'));
    if ('endDate' in b) set('end_date', b.endDate === null ? null : date(b, 'endDate'));
    if ('visibleToAll' in b)
      set('visible_to_all', bool(b, 'visibleToAll') ?? bad('visibleToAll must be true or false'));
    if ('statusNames' in b) {
      if (!settings.customStatuses) bad('custom status names are not allowed in this organization');
      const names = asBody(b.statusNames);
      const next = { ...p.status_names };
      for (const s of STATUSES) {
        if (!(s in names)) continue;
        const n = str(names, s, true) as string;
        if (n.length > 40) bad(`the name of ${s} is at most 40 characters`);
        next[s] = n;
      }
      set('status_names', JSON.stringify(next));
    }
    if ('wipLimits' in b) {
      const limits = { ...p.wip_limits };
      for (const [k, v] of Object.entries(asBody(b.wipLimits))) {
        if (v === null) delete limits[k];
        else if (!Number.isInteger(v) || (v as number) < 1) bad('a limit is a whole number, 1 or more');
        else limits[k] = v as number;
      }
      set('wip_limits', JSON.stringify(limits));
    }
    if ('driveFolderUrn' in b)
      set('drive_folder_urn', await this.links.relink(lens, 'folder', b.driveFolderUrn));
    if ('chatChannelUrn' in b) {
      set('chat_channel_urn', await this.links.relink(lens, 'channel', b.chatChannelUrn));
      set('chat_channel_archived', false);
    }
    const start = 'startDate' in b ? b.startDate : p.start_date;
    const end = 'endDate' in b ? b.endDate : p.end_date;
    if (start && end && (end as string) < (start as string)) bad('endDate is before startDate');
    if (!sets.length) return this.get(lens, id);
    sets.push('updated_at = now()');
    const fx = new Effects();
    await this.db.tx(async (c) => {
      await c.query(`UPDATE projects SET ${sets.join(', ')} WHERE id = $1`, vals);
      if ('visibleToAll' in b && b.visibleToAll !== p.visible_to_all) {
        const members = await this.membersOf(c, id);
        const urn = this.urns.project(id);
        await this.outbox.add(
          c,
          'app.tunako.tasks.project.members.changed',
          urn,
          {
            projectUrn: urn,
            grants: this.grantsOf(members, b.visibleToAll === true),
            previousGrants: this.grantsOf(members, p.visible_to_all),
            refs: [],
          },
          lens.userId,
        );
        (b.visibleToAll ? fx.write : fx.remove).push(this.access.visibleTuple(id));
      }
    });
    await this.access.apply(fx);
    lens.refresh();
    return this.get(lens, id);
  }

  async membersOf(q: Queryable, id: string): Promise<Member[]> {
    const { rows } = await q.query<{
      subject_type: 'user' | 'team';
      subject_id: string;
      role: Member['role'];
    }>(
      `SELECT subject_type, subject_id, role FROM project_members WHERE project_id = $1
       ORDER BY array_position(ARRAY['owner','editor','reader'], role), subject_id`,
      [id],
    );
    return rows.map((r) => ({ subjectType: r.subject_type, subjectId: r.subject_id, role: r.role }));
  }

  async archive(lens: Lens, id: string): Promise<ProjectJson> {
    const p = await this.viewable(lens, id);
    if (!(await lens.owned()).has(p.id)) throw new ForbiddenException('not allowed');
    if (p.status !== 'archived')
      await this.db.query(
        "UPDATE projects SET status = 'archived', archived_at = now(), updated_at = now() WHERE id = $1",
        [id],
      );
    return this.get(lens, id);
  }

  async unarchive(lens: Lens, id: string): Promise<ProjectJson> {
    const p = await this.viewable(lens, id);
    if (!(await lens.owned()).has(p.id)) throw new ForbiddenException('not allowed');
    if (p.status === 'archived')
      await this.db.query(
        "UPDATE projects SET status = 'done', archived_at = NULL, updated_at = now() WHERE id = $1",
        [id],
      );
    return this.get(lens, id);
  }

  /** An archived project, at once (its owner or an admin). */
  async remove(lens: Lens, id: string): Promise<void> {
    const p = await this.find(id);
    const owner = p ? (await lens.owned()).has(p.id) : false;
    if (!p || !(owner || lens.isAdmin())) throw new ForbiddenException('not allowed');
    if (p.status !== 'archived') throw new ConflictException('only an archived project can be deleted');
    await this.purge(p, lens.userId);
  }

  /** Deletes a project with its tasks, announcing each deletion. Drive, Docs and Chat are not touched. */
  async purge(p: ProjectRow, actor: string): Promise<void> {
    const fx = new Effects();
    await this.db.tx(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        'SELECT id FROM tasks WHERE project_id = $1 AND parent_id IS NULL',
        [p.id],
      );
      if (rows.length)
        await this.tasks.deleteTasks(
          tx,
          rows.map((r) => r.id),
          actor,
          fx,
        );
      const members = await this.membersOf(tx, p.id);
      fx.remove.push(...members.map((m) => this.access.memberTuple(p.id, m)), this.access.visibleTuple(p.id));
      if (p.kind !== 'personal') await this.outbox.addDeleted(tx, this.urns.project(p.id), actor);
      await tx.query('DELETE FROM projects WHERE id = $1', [p.id]);
      await this.settings.journal(
        tx,
        actor === 'system' ? 'purge.run' : 'project.deleted',
        actor,
        this.urns.project(p.id),
        { name: p.name },
      );
    });
    await this.access.apply(fx);
  }

  // ---- duplicating ----

  async duplicate(lens: Lens, id: string, raw: unknown): Promise<ProjectJson> {
    const p = await this.viewable(lens, id);
    if (!(await this.settings.mayCreateProject(lens))) throw new ForbiddenException('not allowed');
    const b = asBody(raw);
    const includeDone = bool(b, 'includeDone') ?? false;
    const name = str(b, 'name') ?? `${p.name} (copie)`;
    const copyId = newId();
    const fx = new Effects();
    await this.db.tx(async (tx) => {
      const { rows: tasks } = await tx.query<TaskRow>(
        `SELECT * FROM tasks WHERE project_id = $1 AND ($2 OR status <> 'done') ORDER BY parent_id NULLS FIRST, position`,
        [id, includeDone],
      );
      const { rows: sections } = await tx.query<{ id: string; name: string }>(
        'SELECT id, name FROM sections WHERE project_id = $1 ORDER BY position',
        [id],
      );
      const { rows: labels } = await tx.query<{ id: string; name: string; color: string }>(
        'SELECT id, name, color FROM labels WHERE project_id = $1',
        [id],
      );
      const copy = await this.insert(
        tx,
        fx,
        {
          id: copyId,
          name,
          description: p.description,
          color: p.color,
          kind: p.kind,
          ownerId: lens.userId,
          startDate: p.start_date,
          endDate: p.end_date,
          sections: sections.map((s) => s.name),
          labels,
        },
        lens.userId,
      );
      await tx.query('UPDATE projects SET status_names = $2, wip_limits = $3 WHERE id = $1', [
        copyId,
        JSON.stringify(p.status_names),
        JSON.stringify(p.wip_limits),
      ]);
      const newSections = new Map(
        (
          await tx.query<{ id: string; name: string }>(
            'SELECT id, name FROM sections WHERE project_id = $1',
            [copyId],
          )
        ).rows.map((s) => [s.name, s.id]),
      );
      const newLabels = new Map(
        (
          await tx.query<{ id: string; name: string }>('SELECT id, name FROM labels WHERE project_id = $1', [
            copyId,
          ])
        ).rows.map((l) => [l.name.toLowerCase(), l.id]),
      );
      const sectionName = new Map(sections.map((s) => [s.id, s.name]));
      const labelName = new Map(labels.map((l) => [l.id, l.name.toLowerCase()]));
      const ids = new Map<string, string>();
      for (const t of tasks) {
        const { rows: tl } = await tx.query<{ label_id: string }>(
          'SELECT label_id FROM task_labels WHERE task_id = $1',
          [t.id],
        );
        const { rows: items } = await tx.query<{ text: string }>(
          'SELECT text FROM checklist_items WHERE task_id = $1 ORDER BY position',
          [t.id],
        );
        const made = await this.tasks.insert(
          tx,
          {
            title: t.title,
            description: t.description,
            priority: t.priority,
            status: t.status,
            assigneeId: t.assignee_id,
            dueOn: t.due_on,
            dueTime: t.due_time,
            reminder: t.reminder,
            recurrence: t.recurrence,
            sectionId: t.section_id
              ? (newSections.get(sectionName.get(t.section_id) as string) ?? null)
              : null,
            parentId: t.parent_id ? (ids.get(t.parent_id) ?? null) : null,
            labelIds: tl
              .map((l) => newLabels.get(labelName.get(l.label_id) as string) as string)
              .filter(Boolean),
            checklist: items.map((i) => i.text),
          },
          lens.userId,
          fx,
          { project: copy, quiet: true, position: t.position },
        );
        ids.set(t.id, made.row.id);
      }
    });
    await this.access.apply(fx);
    lens.refresh();
    return this.get(lens, copyId);
  }
}

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  type OnModuleInit,
} from '@nestjs/common';
import { Db } from '@tunako/nest';
import { Access, type Lens } from '../access';
import { SettingsService } from '../admin/settings.service';
import { PRIORITIES, type Priority, UUID } from '../model';
import { addDays, asBody, bad, daysBetween, newId, oneOf, str, weekday } from '../util';

export interface TemplateRole {
  key: string;
  label: string;
  resolver: { type: 'subject-manager' | 'org-role' | 'user' | 'ask'; role?: string; userId?: string };
}

export interface TemplateTask {
  title: string;
  description?: string | null;
  sectionName?: string | null;
  roleKey?: string | null;
  dueOffsetDays?: number | null;
  priority?: Priority;
  labels?: string[];
  checklist?: string[];
}

export interface TemplateBody {
  sections: string[];
  roles: TemplateRole[];
  labels: Array<{ name: string; color: string }>;
  tasks: TemplateTask[];
}

export interface TemplateRow {
  id: string;
  name: string;
  description: string | null;
  scope: 'organization' | 'personal';
  owner_id: string | null;
  purpose: 'arrival' | 'departure' | 'project' | 'other';
  anchor: 'start' | 'arrival' | 'departure' | 'stage';
  applied_by: string | null;
  body: TemplateBody;
  used_count: number;
}

/** Who a role is for, when the template is applied: what the creator said, else what the template resolves. */
export interface RoleContext {
  given?: Record<string, string>;
  /** The user whose manager the `subject-manager` role is (an arrival or a departure). */
  managerUserId?: string | null;
  subjectUserId?: string | null;
}

const ORG_ROLES = ['admin', 'hr', 'dpo', 'director'];

const hrTasks = (...t: Array<[string, number]>): TemplateTask[] =>
  t.map(([title, off]) => ({ title, sectionName: 'RH', roleKey: 'hr', dueOffsetDays: off }));
const itTasks = (...t: Array<[string, number]>): TemplateTask[] =>
  t.map(([title, off]) => ({ title, sectionName: 'IT', roleKey: 'it', dueOffsetDays: off }));
const boss = (...t: Array<[string, number]>): TemplateTask[] =>
  t.map(([title, off]) => ({ title, sectionName: 'Manager', roleKey: 'manager', dueOffsetDays: off }));

const ROLES: TemplateRole[] = [
  { key: 'hr', label: 'RH', resolver: { type: 'org-role', role: 'hr' } },
  { key: 'it', label: 'IT', resolver: { type: 'org-role', role: 'admin' } },
  { key: 'manager', label: 'Manager', resolver: { type: 'subject-manager' } },
];

/** The two templates People's events apply by themselves, as the mockup of the "Modèles" screen has them. */
const SEEDS: Array<Omit<TemplateRow, 'id' | 'used_count' | 'owner_id'>> = [
  {
    name: 'Arrivée d’un salarié',
    description: 'Appliqué par People à chaque embauche. Échéances relatives à la date d’arrivée.',
    scope: 'organization',
    purpose: 'arrival',
    anchor: 'arrival',
    applied_by: 'people.employee.joined',
    body: {
      sections: ['RH', 'IT', 'Manager'],
      roles: ROLES,
      labels: [],
      tasks: [
        ...hrTasks(
          ['Envoyer le contrat et la liste des pièces à fournir', -14],
          ['Faire la déclaration préalable à l’embauche (DPAE)', -5],
          ['Préparer le livret d’accueil et le dossier mutuelle', -7],
        ),
        ...itTasks(
          ['Commander l’ordinateur portable et le téléphone', -12],
          ['Créer le compte Tunako et la messagerie', -5],
          ['Installer et configurer le poste', -4],
          ['Remettre le matériel et les accès', 0],
        ),
        ...boss(
          ['Préparer le planning de la première semaine', -7],
          ['Accueillir la personne et présenter l’équipe', 0],
          ['Faire le point de fin de première semaine', 4],
          ['Bilan de fin de période d’essai', 30],
        ),
      ],
    },
  },
  {
    name: 'Départ d’un salarié',
    description: 'Appliqué par People à chaque départ. Échéances relatives au dernier jour.',
    scope: 'organization',
    purpose: 'departure',
    anchor: 'departure',
    applied_by: 'people.employee.left',
    body: {
      sections: ['RH', 'IT', 'Manager'],
      roles: ROLES,
      labels: [],
      tasks: [
        ...hrTasks(
          ['Préparer le solde de tout compte', -7],
          ['Remettre le certificat de travail et l’attestation', 0],
        ),
        ...itTasks(
          ['Sauvegarder les fichiers de la personne', -3],
          ['Récupérer le matériel et couper les accès', 0],
        ),
        ...boss(['Organiser la passation des dossiers', -10], ['Réaffecter les contacts et les comptes', -5]),
      ],
    },
  },
];

const view = (t: TemplateRow) => ({
  id: t.id,
  name: t.name,
  description: t.description,
  scope: t.scope,
  ownerId: t.owner_id,
  purpose: t.purpose,
  anchor: t.anchor,
  appliedBy: t.applied_by,
  usedCount: t.used_count,
  sections: t.body.sections,
  roles: t.body.roles,
  labels: t.body.labels,
  tasks: t.body.tasks,
});

/** Templates: reusable projects with due dates relative to a reference date, and roles resolved when applied. */
@Injectable()
export class TemplatesService implements OnModuleInit {
  private readonly log = new Logger('Templates');

  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly settings: SettingsService,
  ) {}

  /** The arrival and departure templates exist from the first boot, and an admin may change them. */
  async onModuleInit(): Promise<void> {
    for (const s of SEEDS) {
      const { rowCount } = await this.db.query('SELECT 1 FROM templates WHERE applied_by = $1', [
        s.applied_by,
      ]);
      if (rowCount) continue;
      await this.db.query(
        `INSERT INTO templates (id, name, description, scope, owner_id, purpose, anchor, applied_by, body)
         VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8)`,
        [newId(), s.name, s.description, s.scope, s.purpose, s.anchor, s.applied_by, JSON.stringify(s.body)],
      );
      this.log.log(`template seeded: ${s.name}`);
    }
  }

  async find(id: string): Promise<TemplateRow | null> {
    if (!UUID.test(id)) return null;
    const { rows } = await this.db.query<TemplateRow>('SELECT * FROM templates WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  /** The template that People's events of this kind apply, if an admin did not delete it. */
  async appliedBy(event: 'people.employee.joined' | 'people.employee.left'): Promise<TemplateRow | null> {
    const { rows } = await this.db.query<TemplateRow>(
      'SELECT * FROM templates WHERE applied_by = $1 LIMIT 1',
      [event],
    );
    return rows[0] ?? null;
  }

  private mayRead = (lens: Lens, t: TemplateRow) => t.scope === 'organization' || t.owner_id === lens.userId;
  private mayChange = (lens: Lens, t: TemplateRow) =>
    lens.isAdmin() || (t.scope === 'personal' && t.owner_id === lens.userId);

  async get(lens: Lens, id: string) {
    const t = await this.find(id);
    if (!t || !this.mayRead(lens, t)) throw new ForbiddenException('not allowed');
    return view(t);
  }

  /** For project creation: the template, when the caller may use it. */
  async forUse(lens: Lens, id: string): Promise<TemplateRow> {
    const t = await this.find(id);
    if (!t) throw new BadRequestException('unknown template');
    if (!this.mayRead(lens, t)) throw new ForbiddenException('not allowed');
    return t;
  }

  async list(lens: Lens, purpose?: string) {
    const { rows } = await this.db.query<TemplateRow>(
      `SELECT * FROM templates WHERE (scope = 'organization' OR owner_id = $1) AND ($2::text IS NULL OR purpose = $2)
       ORDER BY scope, name`,
      [lens.userId, purpose ?? null],
    );
    return rows.map(view);
  }

  // ---- writing ----

  private read(
    raw: unknown,
  ): Omit<TemplateRow, 'id' | 'used_count' | 'owner_id' | 'applied_by'> & { fromProjectId?: string } {
    const b = asBody(raw);
    const list = (key: string): unknown[] => {
      const v = b[key];
      if (v === undefined) return [];
      if (!Array.isArray(v)) return bad(`${key} must be a list`);
      return v;
    };
    const tasks = list('tasks').map((x): TemplateTask => {
      const t = asBody(x);
      const off = t.dueOffsetDays;
      if (off !== undefined && off !== null && !Number.isInteger(off))
        bad('dueOffsetDays must be a whole number');
      const p = oneOf(t, 'priority', PRIORITIES);
      return {
        title: str(t, 'title', true) as string,
        description: str(t, 'description') ?? null,
        sectionName: str(t, 'sectionName') ?? null,
        roleKey: str(t, 'roleKey') ?? null,
        dueOffsetDays: (off as number | null | undefined) ?? null,
        priority: p,
        labels: (Array.isArray(t.labels) ? t.labels : []).map(String),
        checklist: (Array.isArray(t.checklist) ? t.checklist : []).map(String),
      };
    });
    const roles = list('roles').map((x): TemplateRole => {
      const r = asBody(x);
      const rs = asBody(r.resolver ?? bad('a role needs a resolver'));
      return {
        key: str(r, 'key', true) as string,
        label: str(r, 'label', true) as string,
        resolver: {
          type: oneOf(
            rs,
            'type',
            ['subject-manager', 'org-role', 'user', 'ask'] as const,
            true,
          ) as TemplateRole['resolver']['type'],
          role: str(rs, 'role'),
          userId: str(rs, 'userId'),
        },
      };
    });
    const keys = new Set(roles.map((r) => r.key));
    for (const t of tasks) if (t.roleKey && !keys.has(t.roleKey)) bad(`the role ${t.roleKey} is not defined`);
    const sections = list('sections').map(String);
    const labels = list('labels').map((l) => {
      const o = asBody(l);
      return { name: str(o, 'name', true) as string, color: str(o, 'color', true) as string };
    });
    return {
      name: str(b, 'name', true) as string,
      description: str(b, 'description') ?? null,
      scope: oneOf(b, 'scope', ['organization', 'personal'] as const, true) as 'organization' | 'personal',
      purpose: oneOf(b, 'purpose', ['arrival', 'departure', 'project', 'other'] as const) ?? 'project',
      anchor: oneOf(b, 'anchor', ['start', 'arrival', 'departure', 'stage'] as const) ?? 'start',
      body: { sections, roles, labels, tasks },
      fromProjectId: str(b, 'fromProjectId'),
    };
  }

  /** A template made from a project: its sections, labels and tasks, dates turned into offsets from its start. */
  private async fromProject(lens: Lens, projectId: string): Promise<TemplateBody> {
    if (!UUID.test(projectId) || !(await lens.viewable()).has(projectId))
      throw new ForbiddenException('not allowed');
    const { rows: p } = await this.db.query<{ start_date: string | null }>(
      'SELECT start_date FROM projects WHERE id = $1',
      [projectId],
    );
    const start = p[0]?.start_date ?? null;
    const q = <T extends object>(sql: string) => this.db.query<T>(sql, [projectId]).then((r) => r.rows);
    const sections = await q<{ name: string }>(
      'SELECT name FROM sections WHERE project_id = $1 ORDER BY position',
    );
    const labels = await q<{ name: string; color: string }>(
      'SELECT name, color FROM labels WHERE project_id = $1 ORDER BY name',
    );
    const tasks = await q<{
      id: string;
      title: string;
      description: string | null;
      priority: Priority;
      due_on: string | null;
      section: string | null;
      labels: string[];
      checklist: string[];
    }>(
      `SELECT t.id, t.title, t.description, t.priority, t.due_on, s.name AS section,
         coalesce((SELECT array_agg(l.name ORDER BY l.name) FROM task_labels tl JOIN labels l ON l.id = tl.label_id WHERE tl.task_id = t.id), '{}') AS labels,
         coalesce((SELECT array_agg(c.text ORDER BY c.position) FROM checklist_items c WHERE c.task_id = t.id), '{}') AS checklist
       FROM tasks t LEFT JOIN sections s ON s.id = t.section_id
       WHERE t.project_id = $1 AND t.parent_id IS NULL ORDER BY s.position NULLS FIRST, t.position`,
    );
    return {
      sections: sections.map((s) => s.name),
      roles: [],
      labels,
      tasks: tasks.map((t) => ({
        title: t.title,
        description: t.description,
        sectionName: t.section,
        roleKey: null,
        dueOffsetDays: start && t.due_on ? daysBetween(start, t.due_on) : null,
        priority: t.priority,
        labels: t.labels,
        checklist: t.checklist,
      })),
    };
  }

  async create(lens: Lens, raw: unknown) {
    const t = this.read(raw);
    if (t.scope === 'organization') this.settings.requireAdmin(lens);
    else if (!(await this.settings.mayCreateProject(lens))) throw new ForbiddenException('not allowed');
    const body = t.fromProjectId ? await this.fromProject(lens, t.fromProjectId) : t.body;
    const id = newId();
    await this.db.query(
      `INSERT INTO templates (id, name, description, scope, owner_id, purpose, anchor, body) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, t.name, t.description, t.scope, lens.userId, t.purpose, t.anchor, JSON.stringify(body)],
    );
    return view((await this.find(id)) as TemplateRow);
  }

  async update(lens: Lens, id: string, raw: unknown) {
    const old = await this.find(id);
    if (!old || !this.mayRead(lens, old) || !this.mayChange(lens, old))
      throw new ForbiddenException('not allowed');
    const t = this.read(raw);
    if (t.scope === 'organization' && !lens.isAdmin()) throw new ForbiddenException('not allowed');
    const body = t.fromProjectId ? await this.fromProject(lens, t.fromProjectId) : t.body;
    await this.db.query(
      'UPDATE templates SET name = $2, description = $3, scope = $4, purpose = $5, anchor = $6, body = $7 WHERE id = $1',
      [id, t.name, t.description, t.scope, t.purpose, t.anchor, JSON.stringify(body)],
    );
    return view((await this.find(id)) as TemplateRow);
  }

  async remove(lens: Lens, id: string): Promise<void> {
    const old = await this.find(id);
    if (!old || !this.mayRead(lens, old) || !this.mayChange(lens, old))
      throw new ForbiddenException('not allowed');
    await this.db.query('DELETE FROM templates WHERE id = $1', [id]);
  }

  async markUsed(id: string): Promise<void> {
    await this.db.query('UPDATE templates SET used_count = used_count + 1 WHERE id = $1', [id]);
  }

  // ---- applying ----

  /** The user of an employee record (People writes `person` once the account exists), or null. */
  async userOfEmployee(employeeId: string): Promise<string | null> {
    return (await this.access.usersOf(`employee:${employeeId}`, 'person'))[0] ?? null;
  }

  /** The manager of a user's employee record, as People wrote it. */
  async managerOf(userId: string): Promise<string | null> {
    const records = await this.access.objectsOf(userId, 'person', 'employee');
    for (const e of records) {
      const m = (await this.access.usersOf(`employee:${e}`, 'manager'))[0];
      if (m) return m;
    }
    return null;
  }

  /** Who each role of the template is, or null when it cannot be resolved (`ask` left blank, no HR). */
  async resolveRoles(body: TemplateBody, ctx: RoleContext): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    for (const r of body.roles) {
      const given = ctx.given?.[r.key];
      if (given) out.set(r.key, given);
      else if (r.resolver.type === 'user') out.set(r.key, r.resolver.userId ?? null);
      else if (r.resolver.type === 'subject-manager') {
        out.set(
          r.key,
          ctx.managerUserId ?? (ctx.subjectUserId ? await this.managerOf(ctx.subjectUserId) : null),
        );
      } else if (r.resolver.type === 'org-role') {
        const role = r.resolver.role ?? '';
        out.set(
          r.key,
          ORG_ROLES.includes(role) ? ((await this.access.usersOf(this.access.org, role))[0] ?? null) : null,
        );
      } else out.set(r.key, null);
    }
    return out;
  }

  /** The dates and the people, computed and not created. */
  async expand(body: TemplateBody, anchorDate: string, roles: Map<string, string | null>) {
    return body.tasks.map((t) => {
      const dueOn =
        t.dueOffsetDays === null || t.dueOffsetDays === undefined
          ? null
          : addDays(anchorDate, t.dueOffsetDays);
      return {
        task: t,
        title: t.title,
        sectionName: t.sectionName ?? null,
        dueOn,
        // A weekend date is kept as it is and flagged, never moved silently.
        weekend: dueOn !== null && [0, 6].includes(weekday(dueOn)),
        assigneeId: t.roleKey ? (roles.get(t.roleKey) ?? null) : null,
      };
    });
  }

  async preview(lens: Lens, id: string, raw: unknown) {
    const t = await this.forUse(lens, id);
    const b = asBody(raw);
    const anchorDate = str(b, 'anchorDate', true) as string;
    const given = b.roles && typeof b.roles === 'object' ? (b.roles as Record<string, string>) : {};
    const roles = await this.resolveRoles(t.body, { given, subjectUserId: str(b, 'subjectUserId') });
    const needed = new Set(t.body.tasks.map((x) => x.roleKey).filter(Boolean));
    const missing = [...needed].filter((k) => !roles.get(k as string));
    if (missing.length) bad(`these roles cannot be resolved: ${missing.join(', ')}`);
    const tasks = await this.expand(t.body, anchorDate, roles);
    return {
      roles: t.body.roles.map((r) => ({ key: r.key, label: r.label, userId: roles.get(r.key) ?? null })),
      tasks: tasks.map(({ title, sectionName, dueOn, weekend, assigneeId }) => ({
        title,
        sectionName,
        dueOn,
        weekend,
        assigneeId,
      })),
    };
  }
}

export { view as templateView };

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '@tunako/nest';
import { Db, Fga, TUNAKO_CONFIG, type TunakoConfig, type Tuple } from '@tunako/nest';
import type { Role, TaskRow } from './model';

export interface Member {
  subjectType: 'user' | 'team';
  subjectId: string;
  role: Role;
}

/**
 * What one signed-in user may see and edit, from OpenFGA. One per request, each question asked once:
 * the sets of project ids come from `listObjects`, so a list of a hundred tasks costs three calls and not a
 * hundred checks. A task is seen by whoever sees its project and by the people on it (see the model).
 */
export class Lens {
  private memo = new Map<string, Promise<unknown>>();

  constructor(
    private readonly fga: Fga,
    readonly user: AuthUser,
  ) {}

  get userId(): string {
    return this.user.id;
  }

  /** Forgets what was asked: after this request changed the tuples, the next answer must read them again. */
  refresh(): void {
    this.memo.clear();
  }

  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (!this.memo.has(key)) this.memo.set(key, load());
    return this.memo.get(key) as Promise<T>;
  }

  /** The `role` claim of the token. */
  isAdmin = (): boolean => this.user.role === 'admin';

  private projects = (relation: string) =>
    this.once(
      `projects:${relation}`,
      async () => new Set(await this.fga.listObjects(`user:${this.userId}`, relation, 'project')),
    );

  viewable = () => this.projects('viewer');
  editable = () => this.projects('can_edit');
  owned = () => this.projects('can_admin');

  async role(projectId: string | null): Promise<Role | null> {
    if (!projectId) return null;
    if ((await this.owned()).has(projectId)) return 'owner';
    if ((await this.editable()).has(projectId)) return 'editor';
    if ((await this.viewable()).has(projectId)) return 'reader';
    return null;
  }

  /** Is the user in this ID group? (`team#member`) */
  inTeam = (teamId: string) =>
    this.once(`team:${teamId}`, () => this.fga.check(`user:${this.userId}`, 'member', `team:${teamId}`));

  /** May the user see this task: its project, or being on it. `watching` comes from the query that loaded it. */
  async canViewTask(
    t: Pick<TaskRow, 'project_id' | 'created_by' | 'assignee_id' | 'watching'>,
  ): Promise<boolean> {
    if (t.created_by === this.userId || t.assignee_id === this.userId || t.watching) return true;
    return t.project_id !== null && (await this.viewable()).has(t.project_id);
  }

  /** The model's `can_edit` of a task: editor of its project, or its creator or assignee. */
  async canEditTask(t: Pick<TaskRow, 'project_id' | 'created_by' | 'assignee_id'>): Promise<boolean> {
    if (t.created_by === this.userId || t.assignee_id === this.userId) return true;
    return t.project_id !== null && (await this.editable()).has(t.project_id);
  }

  /** Deleting is for the editors of the project and the creator, not for the assignee. */
  async canDeleteTask(t: Pick<TaskRow, 'project_id' | 'created_by'>): Promise<boolean> {
    if (t.created_by === this.userId) return true;
    return t.project_id !== null && (await this.editable()).has(t.project_id);
  }
}

/** The OpenFGA writes and deletes a transaction wants, applied once it has committed. */
export class Effects {
  readonly write: Tuple[] = [];
  readonly remove: Tuple[] = [];
}

@Injectable()
export class Access {
  private readonly log = new Logger('Access');
  readonly org: string;

  constructor(
    private readonly fga: Fga,
    private readonly db: Db,
    @Inject(TUNAKO_CONFIG) cfg: TunakoConfig,
  ) {
    this.org = `organization:${cfg.org}`;
  }

  lens = (user: AuthUser): Lens => new Lens(this.fga, user);

  /** The tuples of one grant: a user is `user:<id>`, an ID group `team:<id>#member`. */
  memberTuple(projectId: string, m: Member): Tuple {
    const user = m.subjectType === 'user' ? `user:${m.subjectId}` : `team:${m.subjectId}#member`;
    return { user, relation: m.role, object: `project:${projectId}` };
  }

  /** "Visible to everyone": every member of the organization reads the project. */
  visibleTuple = (projectId: string): Tuple => ({
    user: `${this.org}#member`,
    relation: 'reader',
    object: `project:${projectId}`,
  });

  taskTuples(
    t: Pick<TaskRow, 'id' | 'project_id' | 'created_by' | 'assignee_id'>,
    watchers: string[],
  ): Tuple[] {
    const object = `task:${t.id}`;
    const tuples: Tuple[] = [];
    if (t.project_id) tuples.push({ user: `project:${t.project_id}`, relation: 'project', object });
    if (t.created_by !== 'system') tuples.push({ user: `user:${t.created_by}`, relation: 'creator', object });
    if (t.assignee_id) tuples.push({ user: `user:${t.assignee_id}`, relation: 'assignee', object });
    for (const w of watchers) tuples.push({ user: `user:${w}`, relation: 'watcher', object });
    return tuples;
  }

  /** The ids of the objects of a type a user has a relation on. */
  objectsOf = (userId: string, relation: string, type: string): Promise<string[]> =>
    this.fga.listObjects(`user:${userId}`, relation, type);

  /** The users with a relation on an object (`organization:acme` and `hr`, `employee:<id>` and `manager`). */
  async usersOf(object: string, relation: string): Promise<string[]> {
    const client = await this.fga.ready();
    const { tuples } = await client.read({ object, relation });
    return (tuples ?? [])
      .map((t) => t.key.user)
      .filter((u) => u.startsWith('user:'))
      .map((u) => u.slice(5))
      .sort();
  }

  /**
   * Written AFTER the transaction commits (OpenFGA is not in it). A failure is logged and healed by the
   * full rewrite at boot (`reconcileTuples`), so a crash between commit and write is not forever.
   */
  async apply(fx: Effects): Promise<void> {
    await this.remove(fx.remove);
    await this.write(fx.write);
  }

  async write(tuples: Tuple[]): Promise<void> {
    try {
      await this.fga.write(tuples);
    } catch (err) {
      this.log.error(`could not write ${tuples.length} tuples: ${(err as Error).message}`);
    }
  }

  async remove(tuples: Tuple[]): Promise<void> {
    try {
      await this.fga.delete(tuples);
    } catch (err) {
      this.log.error(`could not delete ${tuples.length} tuples: ${(err as Error).message}`);
    }
  }

  /** Rewrites every tuple this app owns from its tables. Idempotent. */
  async reconcileTuples(): Promise<number> {
    const tuples: Tuple[] = [];
    const { rows: members } = await this.db.query<{
      project_id: string;
      subject_type: 'user' | 'team';
      subject_id: string;
      role: Role;
    }>('SELECT project_id, subject_type, subject_id, role FROM project_members');
    for (const m of members)
      tuples.push(
        this.memberTuple(m.project_id, {
          subjectType: m.subject_type,
          subjectId: m.subject_id,
          role: m.role,
        }),
      );
    const { rows: visible } = await this.db.query<{ id: string }>(
      'SELECT id FROM projects WHERE visible_to_all',
    );
    for (const v of visible) tuples.push(this.visibleTuple(v.id));
    const { rows: tasks } = await this.db.query<
      Pick<TaskRow, 'id' | 'project_id' | 'created_by' | 'assignee_id'> & { watchers: string[] }
    >(
      `SELECT t.id, t.project_id, t.created_by, t.assignee_id,
              coalesce((SELECT array_agg(user_id) FROM task_watchers w WHERE w.task_id = t.id), '{}') AS watchers
       FROM tasks t`,
    );
    for (const t of tasks) tuples.push(...this.taskTuples(t, t.watchers));
    for (let i = 0; i < tuples.length; i += 50) await this.fga.write(tuples.slice(i, i + 50));
    return tuples.length;
  }
}

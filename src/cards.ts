import { Inject, Injectable } from '@nestjs/common';
import { parseUrn, urnToUrl } from '@tunako/contracts';
import {
  type AuthUser,
  type Card,
  type CardProvider,
  Db,
  Fga,
  ForbiddenRefError,
  MissingRefError,
  TUNAKO_CONFIG,
  type TunakoConfig,
} from '@tunako/nest';
import { tr } from './i18n';
import { type ProjectRow, statusName, UUID } from './model';

/**
 * The cards of `tasks:task` and `tasks:project`. The kit instantiates this class inside its own module, so it only
 * asks for kit providers. OpenFGA answers first: somebody who may not view the object learns nothing, not even
 * whether it exists. The task's own `viewer` relation is the model's: its project, or being on it.
 */
@Injectable()
export class TaskCards implements CardProvider {
  constructor(
    private readonly db: Db,
    private readonly fga: Fga,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  private url = (urn: string) => urnToUrl(urn, this.cfg.appUrls.tasks);

  async describe(urn: string, user: AuthUser): Promise<Card> {
    const p = parseUrn(urn);
    const lang = 'fr';
    if (!p || (p.type !== 'task' && p.type !== 'project')) throw new MissingRefError();
    if (!(await this.fga.check(`user:${user.id}`, 'viewer', `${p.type}:${p.id}`)))
      throw new ForbiddenRefError();
    if (!UUID.test(p.id)) throw new MissingRefError();
    return p.type === 'task' ? this.task(urn, p.id, lang) : this.project(urn, p.id, lang);
  }

  private async task(urn: string, id: string, lang: 'fr'): Promise<Card> {
    const { rows } = await this.db.query<{
      title: string;
      status: 'todo' | 'in_progress' | 'blocked' | 'done';
      due_on: string | null;
      assignee_id: string | null;
      assignee_name: string | null;
      status_names: ProjectRow['status_names'] | null;
    }>(
      `SELECT t.title, t.status, t.due_on, t.assignee_id, u.name AS assignee_name, p.status_names
       FROM tasks t LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN directory_users u ON u.user_id = t.assignee_id WHERE t.id = $1`,
      [id],
    );
    const t = rows[0];
    if (!t) throw new MissingRefError();
    const label = statusName(t.status_names ? { status_names: t.status_names } : null, t.status);
    return {
      urn,
      app: 'tasks',
      type: 'task',
      title: t.title,
      subtitle: [label, t.due_on ? tr(lang, 'due')(t.due_on) : null, t.assignee_name ?? t.assignee_id]
        .filter(Boolean)
        .join(' · '),
      state: t.status,
      url: this.url(urn),
      preview: tr(lang, 'cardTask'),
    };
  }

  private async project(urn: string, id: string, lang: 'fr'): Promise<Card> {
    const { rows } = await this.db.query<{ name: string; status: string; total: string; done: string }>(
      `SELECT p.name, p.status, (SELECT count(*) FROM tasks WHERE project_id = p.id AND parent_id IS NULL) AS total,
         (SELECT count(*) FROM tasks WHERE project_id = p.id AND parent_id IS NULL AND status = 'done') AS done
       FROM projects p WHERE p.id = $1`,
      [id],
    );
    const p = rows[0];
    if (!p) throw new MissingRefError();
    return {
      urn,
      app: 'tasks',
      type: 'project',
      title: p.name,
      subtitle: tr(lang, 'tasksCount')(Number(p.total), Number(p.done)),
      state: p.status,
      url: this.url(urn),
      preview: tr(lang, 'cardProject'),
    };
  }
}

import { Injectable } from '@nestjs/common';
import type { AuthUser } from '@tunako/nest';
import { Db } from '@tunako/nest';
import { SettingsService } from './admin/settings.service';
import { Clock } from './clock';
import { type Lang, tr } from './i18n';
import { Urns } from './urns';
import { zonedInstant } from './util';

export interface TodoItem {
  urn: string;
  title: string;
  due: string | null;
  actions: Array<{
    id: string;
    label: string;
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    path: string;
    body?: Record<string, unknown>;
    style?: 'primary' | 'neutral' | 'danger';
  }>;
}

/** What waits for the caller: their tasks due today or overdue, and the tasks of disabled accounts to reassign. */
@Injectable()
export class TodoService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly urns: Urns,
  ) {}

  async list(user: AuthUser, lang: Lang, limit: number) {
    const items = [...(await this.mine(user, lang)), ...(await this.orphans(user, lang))];
    items.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'));
    return { count: items.length, items: items.slice(0, limit) };
  }

  private async mine(user: AuthUser, lang: Lang): Promise<TodoItem[]> {
    const { rows } = await this.db.query<{
      id: string;
      title: string;
      due_on: string;
      due_time: string | null;
    }>(
      `SELECT id, title, due_on, due_time FROM tasks
       WHERE assignee_id = $1 AND status <> 'done' AND assignee_disabled = false AND due_on <= $2
       ORDER BY due_on, due_time NULLS FIRST, array_position(ARRAY['urgent','high','normal','low'], priority)`,
      [user.id, this.clock.today()],
    );
    return rows.map((t) => ({
      urn: this.urns.task(t.id),
      title: t.title,
      due: t.due_time
        ? zonedInstant(t.due_on, t.due_time, this.clock.timezone).toISOString()
        : `${t.due_on}T00:00:00.000Z`,
      actions: [
        {
          id: 'done',
          label: tr(lang, 'done'),
          method: 'POST' as const,
          path: `/api/tasks/${t.id}/complete`,
          style: 'primary' as const,
        },
      ],
    }));
  }

  /** The owner of a project is told when a disabled account leaves tasks in it (the admin may switch this off). */
  private async orphans(user: AuthUser, lang: Lang): Promise<TodoItem[]> {
    if (!(await this.settings.get()).notifyOnDisabledAccounts) return [];
    const { rows } = await this.db.query<{
      project_id: string;
      project: string;
      user_id: string;
      name: string | null;
      n: string;
    }>(
      `SELECT p.id AS project_id, p.name AS project, t.assignee_id AS user_id, u.name, count(*) AS n
       FROM tasks t JOIN projects p ON p.id = t.project_id
       JOIN project_members m ON m.project_id = p.id AND m.subject_type = 'user' AND m.subject_id = $1 AND m.role = 'owner'
       LEFT JOIN directory_users u ON u.user_id = t.assignee_id
       WHERE t.assignee_disabled AND t.status <> 'done' AND p.status <> 'archived' GROUP BY 1, 2, 3, 4 ORDER BY 2`,
      [user.id],
    );
    return rows.map((r) => ({
      urn: this.urns.project(r.project_id),
      title: tr(lang, 'reassign')(Number(r.n), r.name ?? r.user_id, r.project),
      due: null,
      actions: [],
    }));
  }
}

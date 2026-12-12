import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import type { Lens } from '../access';
import { Urns } from '../urns';
import { like } from './tasks.service';

const excerpt = (text: string | null, q: string): string | undefined => {
  if (!text) return undefined;
  const at = Math.max(0, text.toLowerCase().indexOf(q.toLowerCase()) - 40);
  return text
    .slice(at, at + 200)
    .replace(/\s+/g, ' ')
    .trim();
};

/**
 * Title, description and internal comments of the tasks the caller may see, and the names of their projects.
 * Chat's comments are searched in Chat. Rights are applied inside the query, never after it.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly db: Db,
    private readonly urns: Urns,
  ) {}

  async search(lens: Lens, q: { q: string; archived?: string; limit?: string }) {
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const archived = q.archived === 'true';
    const viewable = [...(await lens.viewable())];
    const pattern = like(q.q);
    const { rows: tasks } = await this.db.query<{
      id: string;
      title: string;
      description: string | null;
      status: string;
      due_on: string | null;
      project_name: string | null;
    }>(
      `SELECT t.id, t.title, t.description, t.status, t.due_on, p.name AS project_name
       FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
       WHERE (t.project_id = ANY($1::uuid[]) OR t.created_by = $2 OR t.assignee_id = $2
              OR EXISTS (SELECT 1 FROM task_watchers w WHERE w.task_id = t.id AND w.user_id = $2))
         AND ($3 OR p.status IS NULL OR p.status <> 'archived')
         AND (t.title ILIKE $4 ESCAPE '\\' OR t.description ILIKE $4 ESCAPE '\\'
              OR EXISTS (SELECT 1 FROM comments c WHERE c.task_id = t.id AND c.text ILIKE $4 ESCAPE '\\'))
       ORDER BY (t.title ILIKE $4 ESCAPE '\\') DESC, t.updated_at DESC LIMIT $5`,
      [viewable, lens.userId, archived, pattern, limit],
    );
    const { rows: projects } = await this.db.query<{
      id: string;
      name: string;
      description: string | null;
      status: string;
    }>(
      `SELECT id, name, description, status FROM projects
       WHERE id = ANY($1::uuid[]) AND ($2 OR status <> 'archived') AND (name ILIKE $3 ESCAPE '\\' OR description ILIKE $3 ESCAPE '\\')
       ORDER BY name LIMIT $4`,
      [viewable, archived, pattern, limit],
    );
    const hits = [
      ...projects.map((p) => ({
        urn: this.urns.project(p.id),
        type: 'project' as const,
        title: p.name,
        excerpt: excerpt(p.description, q.q),
        status: p.status,
      })),
      ...tasks.map((t) => ({
        urn: this.urns.task(t.id),
        type: 'task' as const,
        title: t.title,
        excerpt: excerpt(t.description, q.q),
        status: t.status,
        projectName: t.project_name,
        dueOn: t.due_on,
      })),
    ];
    return hits.slice(0, limit);
  }
}

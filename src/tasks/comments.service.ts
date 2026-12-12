import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Db } from '@tunako/nest';
import { type Lens } from '../access';
import { UUID } from '../model';
import { Peers } from '../peers';
import { idOfUrn, Urns } from '../urns';
import { newId } from '../util';
import { TasksService } from './tasks.service';

interface ThreadMessage {
  urn: string;
  authorId: string;
  text: string;
  createdAt: string;
}

/**
 * The comments of a task. With Chat enabled they are the messages of a Chat thread about the task URN and
 * these endpoints proxy to Chat with the caller's token (so rights, mentions and reactions are Chat's own);
 * Tasks keeps only the pointer to the thread. Without Chat Tasks keeps its own flat thread.
 * Chat being on but not answering is an error, never a silent write to the internal thread.
 */
@Injectable()
export class CommentsService {
  constructor(
    private readonly db: Db,
    private readonly tasks: TasksService,
    private readonly peers: Peers,
    private readonly urns: Urns,
  ) {}

  private chat = () => this.peers.enabled('chat');

  private async threadCall<T>(
    token: string | undefined,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const res = await this.peers.call<T>('chat', token, method, path, body);
    if (res.status === 403 || res.status === 404) throw new ForbiddenException('not allowed');
    if (res.status >= 400) throw new ServiceUnavailableException(`Chat refused the request (${res.status})`);
    return res.body;
  }

  async list(lens: Lens, taskId: string, q: { limit?: string; cursor?: string }, token?: string) {
    const { task } = await this.tasks.load(lens, taskId);
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 100) || 100));
    if (this.chat()) {
      const urn = this.urns.task(task.id);
      const thread = await this.threadCall<{ threadUrn: string | null; messages: ThreadMessage[] }>(
        token,
        'GET',
        `/api/threads?about=${encodeURIComponent(urn)}&limit=${limit}`,
      );
      if (thread.threadUrn && thread.threadUrn !== task.chat_thread_urn)
        await this.db.query('UPDATE tasks SET chat_thread_urn = $2 WHERE id = $1', [
          task.id,
          thread.threadUrn,
        ]);
      return {
        backend: 'chat' as const,
        threadUrn: thread.threadUrn ?? null,
        items: thread.messages.map((m) => ({
          id: idOfUrn(m.urn),
          authorId: m.authorId,
          text: m.text,
          messageUrn: m.urn,
          editedAt: null,
          createdAt: m.createdAt,
        })),
        nextCursor: null,
      };
    }
    const offset = Math.max(0, Number(q.cursor ?? 0) || 0);
    const { rows } = await this.db.query<{
      id: string;
      author_id: string;
      text: string;
      former: boolean;
      edited_at: Date | null;
      created_at: Date;
    }>('SELECT * FROM comments WHERE task_id = $1 ORDER BY created_at, id LIMIT $2 OFFSET $3', [
      task.id,
      limit + 1,
      offset,
    ]);
    return {
      backend: 'internal' as const,
      threadUrn: null,
      items: rows.slice(0, limit).map((c) => ({
        id: c.id,
        authorId: c.author_id,
        former: c.former,
        text: c.text,
        messageUrn: null,
        editedAt: c.edited_at?.toISOString() ?? null,
        createdAt: c.created_at.toISOString(),
      })),
      nextCursor: rows.length > limit ? String(offset + limit) : null,
    };
  }

  async add(lens: Lens, taskId: string, text: string, token?: string) {
    const { task } = await this.tasks.load(lens, taskId);
    if (this.chat()) {
      const m = await this.threadCall<ThreadMessage>(
        token,
        'POST',
        `/api/threads?about=${encodeURIComponent(this.urns.task(task.id))}`,
        { text },
      );
      await this.db.tx((tx) =>
        this.tasks.activity(tx, task.id, lens.userId, 'commented', { messageUrn: m.urn }),
      );
      return {
        id: idOfUrn(m.urn),
        authorId: m.authorId,
        text: m.text,
        messageUrn: m.urn,
        editedAt: null,
        createdAt: m.createdAt,
      };
    }
    const id = newId();
    const { rows } = await this.db.tx(async (tx) => {
      const r = await tx.query<{ created_at: Date }>(
        'INSERT INTO comments (id, task_id, author_id, text) VALUES ($1, $2, $3, $4) RETURNING created_at',
        [id, task.id, lens.userId, text],
      );
      await this.tasks.activity(tx, task.id, lens.userId, 'commented', { commentId: id });
      return r;
    });
    return {
      id,
      authorId: lens.userId,
      former: false,
      text,
      messageUrn: null,
      editedAt: null,
      createdAt: rows[0].created_at.toISOString(),
    };
  }

  async edit(lens: Lens, taskId: string, commentId: string, text: string, token?: string) {
    const { task } = await this.tasks.load(lens, taskId);
    if (this.chat()) {
      const m = await this.threadCall<ThreadMessage>(
        token,
        'PATCH',
        `/api/messages/${encodeURIComponent(commentId)}`,
        { text },
      );
      return {
        id: commentId,
        authorId: m.authorId ?? lens.userId,
        text: m.text ?? text,
        messageUrn: m.urn ?? null,
        editedAt: new Date().toISOString(),
        createdAt: m.createdAt ?? new Date().toISOString(),
      };
    }
    const { rows } = UUID.test(commentId)
      ? await this.db.query<{ created_at: Date; former: boolean }>(
          `UPDATE comments SET text = $3, edited_at = now() WHERE id = $1 AND task_id = $2 AND author_id = $4
           RETURNING created_at, former, edited_at`,
          [commentId, task.id, text, lens.userId],
        )
      : { rows: [] };
    if (!rows[0]) throw new ForbiddenException('only the author may edit a comment');
    return {
      id: commentId,
      authorId: lens.userId,
      former: rows[0].former,
      text,
      messageUrn: null,
      editedAt: new Date().toISOString(),
      createdAt: rows[0].created_at.toISOString(),
    };
  }

  async remove(lens: Lens, taskId: string, commentId: string, token?: string): Promise<void> {
    const { task } = await this.tasks.load(lens, taskId);
    if (this.chat()) {
      await this.threadCall(token, 'DELETE', `/api/messages/${encodeURIComponent(commentId)}`);
      return;
    }
    const { rows } = UUID.test(commentId)
      ? await this.db.query<{ author_id: string }>(
          'SELECT author_id FROM comments WHERE id = $1 AND task_id = $2',
          [commentId, task.id],
        )
      : { rows: [] };
    if (!rows[0]) throw new NotFoundException('unknown comment');
    const owner = task.project_id !== null && (await lens.owned()).has(task.project_id);
    if (rows[0].author_id !== lens.userId && !owner) throw new ForbiddenException('not allowed');
    await this.db.query('DELETE FROM comments WHERE id = $1', [commentId]);
  }
}

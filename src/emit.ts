import { Injectable } from '@nestjs/common';
import { type EventRef, extractMentions } from '@tunako/contracts';
import { Outbox } from '@tunako/nest';
import type { TaskRow, Tx } from './model';
import { type ProjectRow, statusName } from './model';
import { Urns } from './urns';

/** What an event needs to say about a task besides the row itself. */
export interface Facts {
  task: TaskRow;
  project: ProjectRow | null;
  watchers?: string[];
  links?: string[];
  attachments?: string[];
}

/**
 * Every event Tasks publishes about a task, in one place so the schemas are respected the same way
 * everywhere. Each call runs in the transaction of the change (`tx`), through the outbox.
 */
@Injectable()
export class Emit {
  constructor(
    private readonly outbox: Outbox,
    private readonly urns: Urns,
  ) {}

  private projectUrn = (f: Facts) => (f.project ? this.urns.project(f.project.id) : null);

  /** The people written `<@id>` in a text. */
  mentions = (text: string | null | undefined): string[] => (text ? extractMentions(text) : []);

  async created(tx: Tx, f: Facts, actor: string, extra: { parentUrn?: string | null } = {}) {
    const t = f.task;
    const refs: EventRef[] = [
      ...(t.source_urn ? [{ urn: t.source_urn, rel: 'source' as const }] : []),
      ...(f.attachments ?? []).map((urn) => ({ urn, rel: 'attachment' as const })),
      ...(f.links ?? []).map((urn) => ({ urn, rel: 'mentions' as const })),
    ];
    await this.outbox.add(
      tx,
      'app.tunako.tasks.task.created',
      this.urns.task(t.id),
      {
        taskUrn: this.urns.task(t.id),
        title: t.title,
        createdBy: t.created_by,
        ...(t.assignee_id ? { assigneeId: t.assignee_id } : {}),
        ...(t.source_urn ? { sourceUrn: t.source_urn } : {}),
        ...(t.due_on ? { dueOn: t.due_on } : {}),
        projectUrn: this.projectUrn(f),
        parentUrn: extra.parentUrn ?? null,
        priority: t.priority,
        dueTime: t.due_time,
        watcherIds: f.watchers ?? [],
        recurrenceOf: t.recurrence_of ? this.urns.task(t.recurrence_of) : null,
        mentions: this.mentions(t.description),
        refs,
      },
      actor,
    );
  }

  async assigned(
    tx: Tx,
    f: Facts,
    actor: string,
    previous: string | null,
    reason: 'creation' | 'manual' | 'departure' | 'disabled' | 'admin' | 'template',
  ) {
    const t = f.task;
    if (!t.assignee_id) return;
    await this.outbox.add(
      tx,
      'app.tunako.tasks.task.assigned',
      this.urns.task(t.id),
      {
        taskUrn: this.urns.task(t.id),
        title: t.title,
        assigneeId: t.assignee_id,
        previousAssigneeId: previous,
        assignedBy: actor,
        reason,
        projectUrn: this.projectUrn(f),
        dueOn: t.due_on,
        sourceUrn: t.source_urn,
        refs: [],
      },
      actor,
    );
  }

  async dueChanged(tx: Tx, f: Facts, actor: string, previousDueOn: string | null) {
    const t = f.task;
    await this.outbox.add(
      tx,
      'app.tunako.tasks.task.due.changed',
      this.urns.task(t.id),
      {
        taskUrn: this.urns.task(t.id),
        title: t.title,
        assigneeId: t.assignee_id,
        projectUrn: this.projectUrn(f),
        previousDueOn,
        dueOn: t.due_on,
        dueTime: t.due_time,
        changedBy: actor,
        refs: [],
      },
      actor,
    );
  }

  async updated(
    tx: Tx,
    f: Facts,
    actor: string,
    changed: Array<'title' | 'status' | 'assignee' | 'project' | 'priority' | 'description'>,
    newMentions: string[] = [],
  ) {
    if (changed.length === 0) return;
    const t = f.task;
    await this.outbox.add(
      tx,
      'app.tunako.tasks.task.updated',
      this.urns.task(t.id),
      {
        taskUrn: this.urns.task(t.id),
        title: t.title,
        changed: changed as [(typeof changed)[number], ...(typeof changed)[number][]],
        status: t.status,
        statusLabel: statusName(f.project as never, t.status),
        assigneeId: t.assignee_id,
        projectUrn: this.projectUrn(f),
        sourceUrn: t.source_urn,
        mentions: newMentions,
        refs: [],
      },
      actor,
    );
  }

  async completed(tx: Tx, f: Facts, actor: string, nextOccurrenceUrn: string | null) {
    const t = f.task;
    await this.outbox.add(
      tx,
      'app.tunako.tasks.task.completed',
      this.urns.task(t.id),
      {
        taskUrn: this.urns.task(t.id),
        title: t.title,
        completedBy: actor,
        ...(t.source_urn ? { sourceUrn: t.source_urn } : {}),
        assigneeId: t.assignee_id,
        projectUrn: this.projectUrn(f),
        dueOn: t.due_on,
        nextOccurrenceUrn,
        refs: [],
      },
      actor,
    );
  }
}

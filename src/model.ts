import type { PoolClient } from 'pg';

export const STATUSES = ['todo', 'in_progress', 'blocked', 'done'] as const;
export type Status = (typeof STATUSES)[number];
export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const KINDS = ['project', 'team', 'personal'] as const;
export type Kind = (typeof KINDS)[number];
export const ROLES = ['owner', 'editor', 'reader'] as const;
export type Role = (typeof ROLES)[number];
export const FREQUENCIES = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'] as const;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DEFAULT_NAMES: Record<Status, string> = {
  todo: 'À faire',
  in_progress: 'En cours',
  blocked: 'Bloquée',
  done: 'Terminée',
};

export interface Recurrence {
  freq: (typeof FREQUENCIES)[number];
  interval?: number;
  until?: string | null;
}

export interface Reminder {
  minutesBefore?: number;
  daysBefore?: number;
  atTime?: string;
}

export interface ProjectRow {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  kind: Kind;
  status: 'active' | 'paused' | 'done' | 'archived';
  owner_id: string | null;
  start_date: string | null;
  end_date: string | null;
  visible_to_all: boolean;
  status_names: Partial<Record<Status, string>>;
  wip_limits: Record<string, number>;
  drive_folder_urn: string | null;
  chat_channel_urn: string | null;
  chat_channel_archived: boolean;
  template_id: string | null;
  source_urn: string | null;
  purpose: 'arrival' | 'departure' | null;
  archived_at: Date | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

export interface TaskRow {
  id: string;
  project_id: string | null;
  section_id: string | null;
  parent_id: string | null;
  title: string;
  description: string | null;
  status: Status;
  priority: Priority;
  position: number;
  created_by: string;
  assignee_id: string | null;
  assignee_disabled: boolean;
  due_on: string | null;
  due_time: string | null;
  reminder: Reminder | null;
  recurrence: Recurrence | null;
  source_app: string | null;
  source_urn: string | null;
  source_label: string | null;
  external_key: string | null;
  chat_thread_urn: string | null;
  recurrence_of: string | null;
  next_occurrence: string | null;
  reminded_for: string | null;
  completed_at: Date | null;
  completed_by: string | null;
  created_at: Date;
  updated_at: Date;
  /** Set by the queries that ask: is the caller a watcher? */
  watching?: boolean;
}

export const statusName = (p: Pick<ProjectRow, 'status_names'> | null, s: Status): string =>
  p?.status_names?.[s] || DEFAULT_NAMES[s];

/** The whole status-name map of a project, defaults filled in. */
export const statusNames = (p: Pick<ProjectRow, 'status_names'> | null): Record<Status, string> =>
  Object.fromEntries(STATUSES.map((s) => [s, statusName(p, s)])) as Record<Status, string>;

/** Anything that runs a query inside a transaction. */
export type Tx = PoolClient;

export const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

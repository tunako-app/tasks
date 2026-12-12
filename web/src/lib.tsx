import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, useApi, useDirectory, useUser } from '@tunako/react';
import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router';

// ---- types: what the pages read from the API (openapi/tasks.yaml) ----

export type Status = 'todo' | 'in_progress' | 'blocked' | 'done';
export type Priority = 'low' | 'normal' | 'high' | 'urgent';
export const STATUSES: Status[] = ['todo', 'in_progress', 'blocked', 'done'];
export const PRIORITIES: Priority[] = ['low', 'normal', 'high', 'urgent'];

export interface Label {
  id: string;
  projectId: string;
  name: string;
  color: string;
}
export interface Section {
  id: string;
  projectId: string;
  name: string;
  position: number;
  taskCount?: number;
  doneCount?: number;
}
export interface Source {
  app: string;
  urn: string;
  label?: string | null;
}
export interface Task {
  id: string;
  urn: string;
  title: string;
  description: string | null;
  status: Status;
  statusLabel: string;
  priority: Priority;
  projectId: string | null;
  projectName: string | null;
  sectionId: string | null;
  parentId: string | null;
  position: number;
  createdBy: string;
  assigneeId: string | null;
  assigneeDisabled: boolean;
  watcherIds: string[];
  dueOn: string | null;
  dueTime: string | null;
  overdue: boolean;
  reminder: { minutesBefore?: number; daysBefore?: number; atTime?: string } | null;
  recurrence: { freq: string; interval?: number; until?: string | null } | null;
  labels: Label[];
  source: Source | null;
  subtasks: { total: number; done: number };
  checklist: { total: number; done: number };
  attachmentCount: number;
  commentCount: number;
  createdAt: string;
  completedAt: string | null;
  can: { edit: boolean; comment: boolean };
}
export interface TaskDetail extends Task {
  checklistItems: Array<{ id: string; text: string; done: boolean; position: number }>;
  attachments: Array<{
    id: string;
    fileUrn: string;
    addedBy: string;
    addedAt: string;
    shareWarning: string | null;
  }>;
  links: Array<{ id: string; urn: string; rel: string }>;
  subtaskList: Task[];
  comments: { backend: 'chat' | 'internal'; threadUrn: string | null };
}
export interface Project {
  id: string;
  urn: string;
  name: string;
  description: string | null;
  color: string | null;
  kind: 'project' | 'team' | 'personal';
  status: 'active' | 'paused' | 'done' | 'archived';
  ownerId: string | null;
  startDate: string | null;
  endDate: string | null;
  role: 'owner' | 'editor' | 'reader';
  visibleToAll: boolean;
  statusNames: Record<Status, string>;
  wipLimits: Record<string, number>;
  sections?: Section[];
  labels?: Label[];
  driveFolderUrn: string | null;
  chatChannelUrn: string | null;
  chatChannelArchived?: boolean;
  templateId: string | null;
  progress: { total: number; done: number; overdue: number };
  nextDueOn: string | null;
  memberPreview: string[];
  memberCount?: number;
  purgeAt: string | null;
  warnings?: string[];
}
export interface Member {
  subjectType: 'user' | 'team';
  subjectId: string;
  role: 'owner' | 'editor' | 'reader';
  name?: string;
}
export interface MyTasks {
  overdue: Task[];
  today: Task[];
  upcoming: Task[];
  noDate: Task[];
  doneToday: Task[];
  counts: { open: number; overdue: number; bySource: Record<string, number> };
}
export interface TasksConfig {
  canCreateProject: boolean;
  customStatuses: boolean;
  timezone: string;
  projectVisibility: 'everyone' | 'invitation';
  offerChatChannel: boolean;
  offerDriveFolder: boolean;
  archiveRetentionMonths: number | null;
  defaultStatusNames: Record<Status, string>;
}
export interface Template {
  id: string;
  name: string;
  description?: string | null;
  scope: 'organization' | 'personal';
  purpose: 'arrival' | 'departure' | 'project' | 'other';
  anchor: 'start' | 'arrival' | 'departure' | 'stage';
  appliedBy?: string | null;
  usedCount: number;
  sections: string[];
  roles: Array<{ key: string; label: string; resolver: { type: string; role?: string; userId?: string } }>;
  labels: Array<{ name: string; color: string }>;
  tasks: Array<{
    title: string;
    description?: string | null;
    sectionName?: string | null;
    roleKey?: string | null;
    dueOffsetDays?: number | null;
    priority?: Priority;
  }>;
}
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

// ---- API access: every query key starts with `tasks`, so the live stream refreshes it ----

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export function useTasksApi() {
  const api = useApi('tasks');
  return useMemo(() => {
    function send<T>(method: Method, path: string, body?: unknown): Promise<T> {
      if (method === 'GET') return api.get<T>(path);
      if (method === 'POST') return api.post<T>(path, body);
      if (method === 'PUT') return api.put<T>(path, body);
      if (method === 'PATCH') return api.patch<T>(path, body);
      return api.del<T>(path);
    }
    return { send };
  }, [api]);
}

export function useGet<T>(path: string | null, options: { enabled?: boolean } = {}) {
  const tasks = useTasksApi();
  return useQuery({
    queryKey: ['tasks', path],
    queryFn: () => tasks.send<T>('GET', path as string),
    enabled: path !== null && options.enabled !== false,
  });
}

/** A write, then every `tasks` query is read again. */
export function useAct<T = unknown, V = unknown>(
  method: Method,
  path: string | ((v: V) => string),
  body?: (v: V) => unknown,
) {
  const tasks = useTasksApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) =>
      tasks.send<T>(method, typeof path === 'function' ? path(v) : path, body ? body(v) : v),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks'] }),
  });
}

export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    const b = err.body as { message?: string | string[] } | string | undefined;
    const m = typeof b === 'string' ? b : b?.message;
    return `${Array.isArray(m) ? m.join(' ; ') : (m ?? 'Erreur')} (${err.status})`;
  }
  return err instanceof Error ? err.message : String(err);
}

export const useTasksConfig = () => useGet<TasksConfig>('/api/config');
export const useProjects = (status = 'active') =>
  useGet<Page<Project>>(`/api/projects?status=${status}&limit=100`);

/** Names of people by id: ID's directory, shared by every screen. */
export function useNames() {
  const { people, nameOf } = useDirectory();
  const me = useUser();
  return { people, nameOf, me: me.id, isAdmin: me.role === 'admin' };
}

// ---- formatting, in French ----

const fmt = (opts: Intl.DateTimeFormatOptions) => (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', ...opts }).format(
        new Date(`${iso.slice(0, 10)}T00:00:00Z`),
      )
    : '';
export const fmtDay = fmt({ weekday: 'short', day: 'numeric', month: 'short' });
export const fmtShort = fmt({ day: 'numeric', month: 'short' });
export const fmtFull = fmt({ day: 'numeric', month: 'long', year: 'numeric' });
export const fmtLong = fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const fmtMonth = fmt({ month: 'long', year: 'numeric' });
export const fmtMoment = (iso: string | null | undefined) =>
  iso
    ? new Intl.DateTimeFormat('fr-FR', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(iso))
    : '';
export const hour = (t: string | null) => (t ? `${t.slice(0, 2)} h ${t.slice(3, 5)}` : '');
export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');

/** "Aujourd'hui", "Demain", "Mer. 9 déc." and, when late, how late. */
export function dueText(t: Pick<Task, 'dueOn' | 'dueTime'>): string {
  if (!t.dueOn) return 'Sans date';
  const d = daysBetween(today(), t.dueOn);
  const at = t.dueTime ? ` ${hour(t.dueTime)}` : '';
  if (d === 0) return t.dueTime ? `Auj.${at}` : "Aujourd'hui";
  if (d === 1) return `Demain${at}`;
  return `${fmtDay(t.dueOn)}${at}`;
}
export const lateText = (t: Pick<Task, 'dueOn' | 'overdue'>): string | null => {
  if (!t.overdue || !t.dueOn) return null;
  const n = daysBetween(t.dueOn, today());
  return `${n} jour${n > 1 ? 's' : ''} de retard`;
};

export const PRIORITY_LABEL: Record<Priority, string> = {
  low: 'Basse',
  normal: 'Normale',
  high: 'Haute',
  urgent: 'Urgente',
};
export const SOURCE_LABEL: Record<string, string> = {
  manual: 'Saisies à la main',
  crm: 'CRM',
  invoicerr: 'Invoicerr',
  people: 'People',
  chat: 'Chat',
  mail: 'Mail',
  notes: 'Notes',
  forms: 'Forms',
  expenses: 'Expenses',
  drive: 'Drive',
};
export const COLORS: Array<{ id: string; name: string; hex: string }> = [
  { id: 'terracotta', name: 'Terracotta', hex: '#c4623f' },
  { id: 'bleu', name: 'Bleu', hex: '#3b7bbf' },
  { id: 'vert', name: 'Vert', hex: '#3f9a5c' },
  { id: 'ocre', name: 'Ocre', hex: '#b88a2a' },
  { id: 'violet', name: 'Violet', hex: '#7a62a8' },
  { id: 'ardoise', name: 'Ardoise', hex: '#56707f' },
];

// ---- small pieces, in the look of the mockups ----

export type Tone = 'success' | 'warning' | 'info' | 'danger' | 'neutral';

export const Pill = ({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) => (
  <span className={`ts-pill ts-pill--${tone}`}>{children}</span>
);

const STATUS_TONE: Record<Status, Tone> = {
  todo: 'neutral',
  in_progress: 'info',
  blocked: 'warning',
  done: 'success',
};
export const StatusPill = ({ task }: { task: Pick<Task, 'status' | 'statusLabel'> }) => (
  <Pill tone={STATUS_TONE[task.status]}>
    {task.status === 'done' ? `✓ ${task.statusLabel}` : task.statusLabel}
  </Pill>
);

export const PriorityPill = ({ priority }: { priority: Priority }) => (
  <Pill tone={priority === 'urgent' ? 'danger' : priority === 'high' ? 'warning' : 'neutral'}>
    {priority === 'urgent' || priority === 'high' ? '⚠ ' : ''}
    {PRIORITY_LABEL[priority]}
  </Pill>
);

export function Avatar({ userId, size = 24 }: { userId: string | null | undefined; size?: number }) {
  const { nameOf } = useNames();
  const name = userId ? nameOf(userId) : '';
  return (
    <span
      className="ts-avatar"
      style={{ width: size, height: size, fontSize: Math.round(size / 2.6) }}
      title={name}
      role="img"
      aria-label={name || 'Personne'}
    >
      {name ? initials(name) : '?'}
    </span>
  );
}

export const Dot = ({ color }: { color: string | null }) => (
  <span className="ts-dot" style={{ background: color ?? 'var(--muted-foreground)' }} aria-hidden="true" />
);

export function PageHead({
  title,
  sub,
  actions,
}: {
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="ts-head">
      <div>
        <h1 className="ts-title">{title}</h1>
        {sub ? <p className="ts-sub">{sub}</p> : null}
      </div>
      {actions ? <div className="ts-actions">{actions}</div> : null}
    </div>
  );
}

export function Panel({
  title,
  note,
  children,
  tone,
}: {
  title?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
  tone?: 'danger';
}) {
  return (
    <section className={`ts-panel${tone ? ` ts-panel--${tone}` : ''}`}>
      {title ? (
        <header className="ts-panel__head">
          <h2>{title}</h2>
          {note ? <span className="ts-note">{note}</span> : null}
        </header>
      ) : null}
      <div className="ts-panel__body">{children}</div>
    </section>
  );
}

export const Notice = ({ children, tone = 'info' }: { children: ReactNode; tone?: Tone }) => (
  <div className={`ts-notice ts-notice--${tone}`} role={tone === 'danger' ? 'alert' : 'note'}>
    {children}
  </div>
);

export const Field = ({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) => (
  // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child, passed in
  <label className={`ts-field${wide ? ' ts-field--wide' : ''}`}>
    <span>{label}</span>
    {children}
  </label>
);

export const Empty = ({ children }: { children: ReactNode }) => <p className="ts-empty">{children}</p>;
export const Loading = () => <p className="ts-empty">Chargement…</p>;

export function ErrorLine({ error }: { error: unknown }) {
  return error ? (
    <p className="tk-error" role="alert">
      {errorText(error)}
    </p>
  ) : null;
}

/** A round tick box: the whole task list is made of them. */
export function Tick({
  task,
  onToggle,
  disabled,
}: {
  task: Pick<Task, 'title' | 'status'>;
  onToggle: () => void;
  disabled?: boolean;
}) {
  const done = task.status === 'done';
  return (
    // biome-ignore lint/a11y/useSemanticElements: a round tick button, an input could not be styled like the mockup
    <button
      type="button"
      className={`ts-tick${done ? ' ts-tick--done' : ''}`}
      role="checkbox"
      aria-checked={done}
      aria-label={`${done ? 'Rouvrir' : 'Terminer'} : ${task.title}`}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      {done ? '✓' : ''}
    </button>
  );
}

/** A modal dialog: focus goes in, Escape and the backdrop close it. */
export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('input, textarea, select, button')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, [onClose]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the click on the backdrop is a convenience, Escape and the close button are the keyboard way
    <div className="ts-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        className={`ts-modal${wide ? ' ts-modal--wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="ts-modal__head">
          <h2>{title}</h2>
          <button type="button" className="tk-btn tk-btn--ghost" aria-label="Fermer" onClick={onClose}>
            ✕
          </button>
        </header>
        <div className="ts-modal__body">{children}</div>
        {footer ? <footer className="ts-modal__foot">{footer}</footer> : null}
      </div>
    </div>
  );
}

/** A person chosen in ID's directory. */
export function PersonSelect({
  value,
  onChange,
  label,
  none = 'Personne',
}: {
  value: string | null;
  onChange: (id: string | null) => void;
  label: string;
  none?: string;
}) {
  const { people } = useNames();
  return (
    <select
      className="ts-input"
      aria-label={label}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value || null)}
    >
      <option value="">{none}</option>
      {people.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}

export const TaskLink = ({ task, children }: { task: Pick<Task, 'id'>; children: ReactNode }) => (
  <Link className="ts-tasklink" to={`?task=${task.id}`}>
    {children}
  </Link>
);

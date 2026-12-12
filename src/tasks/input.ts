import { isUrn } from '@tunako/contracts';
import {
  FREQUENCIES,
  PRIORITIES,
  type Priority,
  type Recurrence,
  type Reminder,
  STATUSES,
  type Status,
} from '../model';
import { asBody, type Body, bad, date, has, isDay, isTime, oneOf, str, strings } from '../util';

/** What a creation says, validated. Services build the same shape without going through a body. */
export interface TaskInput {
  title: string;
  description?: string | null;
  priority?: Priority;
  status?: Status;
  assigneeId?: string | null;
  dueOn?: string | null;
  dueTime?: string | null;
  reminder?: Reminder | null;
  recurrence?: Recurrence | null;
  labelIds?: string[];
  watcherIds?: string[];
  projectId?: string | null;
  sectionId?: string | null;
  parentId?: string | null;
  source?: { app: string; urn: string; label?: string | null } | null;
  externalKey?: string;
  checklist?: string[];
  attachments?: string[];
  links?: string[];
}

/** What an update says: only the keys present were sent (a key set to null clears the field). */
export interface TaskPatch extends Partial<Omit<TaskInput, 'title'>> {
  title?: string;
  position?: number;
}

const nullable = <T>(b: Body, key: string, read: () => T | undefined): T | null | undefined =>
  has(b, key) && b[key] === null ? null : read();

export function readReminder(v: unknown): Reminder {
  const r = asBody(v);
  const out: Reminder = {};
  if (r.minutesBefore !== undefined) {
    if (!Number.isInteger(r.minutesBefore) || (r.minutesBefore as number) < 0)
      bad('reminder.minutesBefore must be a whole number, 0 or more');
    out.minutesBefore = r.minutesBefore as number;
  }
  if (r.daysBefore !== undefined) {
    if (!Number.isInteger(r.daysBefore) || (r.daysBefore as number) < 0 || (r.daysBefore as number) > 30)
      bad('reminder.daysBefore must be between 0 and 30');
    out.daysBefore = r.daysBefore as number;
  }
  if (r.atTime !== undefined) {
    if (typeof r.atTime !== 'string' || !isTime(r.atTime)) bad('reminder.atTime must be HH:mm');
    out.atTime = r.atTime as string;
  }
  if (out.minutesBefore === undefined && out.daysBefore === undefined)
    bad('a reminder has minutesBefore or daysBefore');
  return out;
}

export function readRecurrence(v: unknown): Recurrence {
  const r = asBody(v);
  const freq = oneOf(r, 'freq', FREQUENCIES, true) as Recurrence['freq'];
  const interval = r.interval === undefined ? 1 : r.interval;
  if (!Number.isInteger(interval) || (interval as number) < 1) bad('recurrence.interval must be 1 or more');
  const until = r.until === undefined || r.until === null ? null : String(r.until);
  if (until !== null && !isDay(until)) bad('recurrence.until must be a date (YYYY-MM-DD)');
  return { freq, interval: interval as number, until };
}

function readSource(v: unknown): NonNullable<TaskInput['source']> {
  const s = asBody(v);
  const urn = str(s, 'urn', true) as string;
  if (!isUrn(urn)) bad('source.urn is not a URN');
  return { app: str(s, 'app', true) as string, urn, label: str(s, 'label') ?? null };
}

function readUrns(b: Body, key: string): string[] | undefined {
  const list = strings(b, key);
  for (const u of list ?? []) if (!isUrn(u)) bad(`${key} must hold URNs`);
  return list;
}

/** The fields a creation and an update share. */
function readCommon(b: Body): Omit<TaskPatch, 'title'> {
  const out: Omit<TaskPatch, 'title'> = {};
  if (has(b, 'description')) out.description = b.description === null ? null : (str(b, 'description') ?? '');
  if (has(b, 'priority')) out.priority = oneOf(b, 'priority', PRIORITIES, true);
  if (has(b, 'status')) out.status = oneOf(b, 'status', STATUSES, true);
  if (has(b, 'assigneeId')) out.assigneeId = nullable(b, 'assigneeId', () => str(b, 'assigneeId'));
  if (has(b, 'dueOn')) out.dueOn = nullable(b, 'dueOn', () => date(b, 'dueOn'));
  if (has(b, 'dueTime')) {
    const t = nullable(b, 'dueTime', () => str(b, 'dueTime'));
    if (t && !isTime(t)) bad('dueTime must be HH:mm');
    out.dueTime = t;
  }
  if (has(b, 'reminder')) out.reminder = b.reminder === null ? null : readReminder(b.reminder);
  if (has(b, 'recurrence')) out.recurrence = b.recurrence === null ? null : readRecurrence(b.recurrence);
  if (has(b, 'labelIds')) out.labelIds = strings(b, 'labelIds') ?? [];
  if (has(b, 'watcherIds')) out.watcherIds = strings(b, 'watcherIds') ?? [];
  if (has(b, 'projectId')) out.projectId = nullable(b, 'projectId', () => str(b, 'projectId'));
  if (has(b, 'sectionId')) out.sectionId = nullable(b, 'sectionId', () => str(b, 'sectionId'));
  return out;
}

export function parseCreate(raw: unknown): TaskInput {
  const b = asBody(raw);
  const title = str(b, 'title', true) as string;
  if (title.length > 300) bad('title is at most 300 characters');
  const input: TaskInput = { title, ...readCommon(b) };
  if (has(b, 'parentId')) input.parentId = nullable(b, 'parentId', () => str(b, 'parentId'));
  if (has(b, 'source') && b.source !== null) input.source = readSource(b.source);
  // The first version's `sourceUrn`: still accepted, the app is the one of the URN.
  if (!input.source && b.sourceUrn !== undefined && b.sourceUrn !== null) {
    const urn = str(b, 'sourceUrn', true) as string;
    if (!isUrn(urn)) bad('sourceUrn is not a URN');
    input.source = { app: urn.split(':')[3], urn, label: null };
  }
  input.externalKey = str(b, 'externalKey');
  if ((input.externalKey?.length ?? 0) > 128) bad('externalKey is at most 128 characters');
  const checklist = strings(b, 'checklist');
  if (checklist?.some((t) => t.trim() === '' || t.length > 300))
    bad('a checklist box has 1 to 300 characters');
  input.checklist = checklist;
  input.attachments = readUrns(b, 'attachments');
  input.links = readUrns(b, 'links');
  return input;
}

export function parsePatch(raw: unknown): TaskPatch {
  const b = asBody(raw);
  const patch: TaskPatch = readCommon(b);
  if (has(b, 'title')) {
    const title = str(b, 'title', true) as string;
    if (title.length > 300) bad('title is at most 300 characters');
    patch.title = title;
  }
  if (has(b, 'position')) {
    if (!Number.isInteger(b.position) || (b.position as number) < 0) bad('position must be 0 or more');
    patch.position = b.position as number;
  }
  return patch;
}

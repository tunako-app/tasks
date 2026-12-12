import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { QueryResult, QueryResultRow } from 'pg';

/** Anything that runs a query: the pool (`Db`) or the client of a transaction. */
export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<R>>;
}

export const newId = (): string => randomUUID();

// ---- request validation: a few plain checks, no schema library ----

export const bad = (message: string): never => {
  throw new BadRequestException(message);
};

export type Body = Record<string, unknown>;

export function asBody(value: unknown): Body {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return bad('a JSON object is expected');
  return value as Body;
}

export function str(b: Body, key: string, required = false): string | undefined {
  const v = b[key];
  if (v === undefined || v === null) return required ? bad(`${key} is required`) : undefined;
  if (typeof v !== 'string' || (required && v.trim() === '')) return bad(`${key} must be a non-empty string`);
  return v.trim();
}

export function oneOf<T extends string>(
  b: Body,
  key: string,
  allowed: readonly T[],
  required = false,
): T | undefined {
  const v = b[key];
  if (v === undefined || v === null) return required ? bad(`${key} is required`) : undefined;
  if (typeof v !== 'string' || !allowed.includes(v as T))
    return bad(`${key} must be one of ${allowed.join(', ')}`);
  return v as T;
}

export function bool(b: Body, key: string): boolean | undefined {
  const v = b[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') return bad(`${key} must be true or false`);
  return v;
}

export function num(b: Body, key: string, required = false): number | undefined {
  const v = b[key];
  if (v === undefined || v === null) return required ? bad(`${key} is required`) : undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) return bad(`${key} must be a number`);
  return v;
}

export function date(b: Body, key: string, required = false): string | undefined {
  const v = str(b, key, required);
  if (v === undefined) return undefined;
  if (!isDay(v)) return bad(`${key} must be a date (YYYY-MM-DD)`);
  return v;
}

export function strings(b: Body, key: string): string[] | undefined {
  const v = b[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string'))
    return bad(`${key} must be a list of strings`);
  return v as string[];
}

/** True when the key is present in the body, even as null (a PATCH clears a field with null). */
export const has = (b: Body, key: string): boolean => key in b;

// ---- calendar days as 'YYYY-MM-DD' strings, computed in UTC so no time zone moves them ----

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDay(s: string): boolean {
  if (!DAY_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export const dayOf = (d: Date): string => d.toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return dayOf(d);
}

/** 0 = Sunday ... 6 = Saturday. */
export const weekday = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay();

/** The calendar day of an instant in a time zone (the site's), UTC when none. */
export function dayInZone(instant: Date, timeZone?: string | null): string {
  if (!timeZone) return dayOf(instant);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(instant);
  } catch {
    return dayOf(instant);
  }
}

/** A calendar day moved by whole months, clamped to the end of a shorter month (31 January + 1 month = 28 February). */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return dayOf(first);
}

/** The whole days from `a` to `b` (negative when `b` is earlier). */
export const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export const isTime = (s: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

/** The instant at which the wall clock of a time zone shows `day` at `time` (HH:mm). DST-safe enough for reminders. */
export function zonedInstant(day: string, time: string, timeZone: string): Date {
  const guess = new Date(`${day}T${time}:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(guess);
  const at = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const shown = Date.UTC(at('year'), at('month') - 1, at('day'), at('hour'), at('minute'), at('second'));
  return new Date(guess.getTime() - (shown - guess.getTime()));
}

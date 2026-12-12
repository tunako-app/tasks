import { Injectable } from '@nestjs/common';
import { dayInZone, dayOf } from './util';

/**
 * The current moment, replaceable in tests so "today" and "overdue" can be tested on any day. A due date is a
 * calendar day, so "today" is the day in the organization's time zone (TASKS_TIMEZONE, Europe/Paris by default).
 */
@Injectable()
export class Clock {
  private fixed: Date | null = null;
  readonly timezone = process.env.TASKS_TIMEZONE ?? 'Europe/Paris';

  now(): Date {
    return this.fixed ?? new Date();
  }

  today(): string {
    return dayInZone(this.now(), this.timezone);
  }

  /** The calendar day of an instant in the organization's time zone. */
  dayOf(instant: Date): string {
    return dayInZone(instant, this.timezone);
  }

  /** Tests only: freeze the clock (null releases it). */
  freeze(at: Date | string | null): void {
    this.fixed = at === null ? null : new Date(at);
  }
}

export { dayOf };

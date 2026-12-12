import type { Recurrence } from './model';
import { addDays, addMonths } from './util';

/**
 * The due date of the next occurrence, counted from the due date of the one just completed (or from today when
 * it had none). Null when the rule has an end and the next date falls after it. A month that is too short
 * clamps (31 January + 1 month = 28 February); the following one counts from the clamped date.
 */
export function nextDue(rule: Recurrence, from: string): string | null {
  const n = Math.max(1, rule.interval ?? 1);
  const next =
    rule.freq === 'daily'
      ? addDays(from, n)
      : rule.freq === 'weekly'
        ? addDays(from, 7 * n)
        : rule.freq === 'monthly'
          ? addMonths(from, n)
          : rule.freq === 'quarterly'
            ? addMonths(from, 3 * n)
            : addMonths(from, 12 * n);
  return rule.until && next > rule.until ? null : next;
}

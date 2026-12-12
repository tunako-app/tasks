import { describe, expect, it } from 'vitest';
import { nextDue } from './recurrence';

describe('recurrence', () => {
  it.each([
    [{ freq: 'daily' as const }, '2026-12-31', '2027-01-01'],
    [{ freq: 'daily' as const, interval: 3 }, '2026-12-10', '2026-12-13'],
    [{ freq: 'weekly' as const }, '2026-12-14', '2026-12-21'],
    [{ freq: 'monthly' as const }, '2026-12-15', '2027-01-15'],
    [{ freq: 'monthly' as const }, '2026-01-31', '2026-02-28'],
    [{ freq: 'quarterly' as const }, '2026-11-30', '2027-02-28'],
    [{ freq: 'yearly' as const }, '2028-02-29', '2029-02-28'],
  ])('%j from %s gives %s', (rule, from, expected) => {
    expect(nextDue(rule, from)).toBe(expected);
  });

  it('stops after the end date', () => {
    expect(nextDue({ freq: 'weekly', until: '2026-12-20' }, '2026-12-14')).toBeNull();
    expect(nextDue({ freq: 'weekly', until: '2026-12-21' }, '2026-12-14')).toBe('2026-12-21');
  });
});

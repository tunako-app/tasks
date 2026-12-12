import { addDays, addMonths, isDay, weekday } from './util';

// The quick-add line ("Relancer Verdier pour la pose demain @Karim #Chantier Verdier 2027"): one parser for the
// web line, the phone and Chat's /task. It only reads words; who "@Karim" is and which project "#Chantier..." is
// are answered by the service, which knows the people and the projects.

export interface QuickAdd {
  title: string;
  dueOn: string | null;
  dueTime: string | null;
  priority: 'low' | 'normal' | 'high' | 'urgent' | null;
  /** The `@name` words, without the `@`. */
  people: string[];
  /** Everything after `#` up to the next token: a project name, possibly several words. */
  project: string | null;
}

/** Lower case, accents removed, same length as the input (so spans found in one are valid in the other). */
const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const MONTHS: Record<string, number> = {
  janvier: 1,
  janv: 1,
  january: 1,
  jan: 1,
  fevrier: 2,
  fevr: 2,
  fev: 2,
  february: 2,
  feb: 2,
  mars: 3,
  march: 3,
  mar: 3,
  avril: 4,
  avr: 4,
  april: 4,
  apr: 4,
  mai: 5,
  may: 5,
  juin: 6,
  june: 6,
  jun: 6,
  juillet: 7,
  juil: 7,
  july: 7,
  jul: 7,
  aout: 8,
  august: 8,
  aug: 8,
  septembre: 9,
  sept: 9,
  sep: 9,
  september: 9,
  octobre: 10,
  oct: 10,
  october: 10,
  novembre: 11,
  nov: 11,
  november: 11,
  decembre: 12,
  dec: 12,
  december: 12,
};
const DAYS: Record<string, number> = {
  dimanche: 0,
  sunday: 0,
  lundi: 1,
  monday: 1,
  mardi: 2,
  tuesday: 2,
  mercredi: 3,
  wednesday: 3,
  jeudi: 4,
  thursday: 4,
  vendredi: 5,
  friday: 5,
  samedi: 6,
  saturday: 6,
};
const PRIORITY: Record<string, QuickAdd['priority']> = {
  urgent: 'urgent',
  urgente: 'urgent',
  haute: 'high',
  high: 'high',
  normale: 'normal',
  normal: 'normal',
  basse: 'low',
  low: 'low',
};

const monthAlt = Object.keys(MONTHS)
  .sort((a, b) => b.length - a.length)
  .join('|');
const dayAlt = Object.keys(DAYS).join('|');
const PERSON = /(?<![\w])@([\w.'-]+)/u;
const pad = (n: number) => String(n).padStart(2, '0');

/** A day of the year as 'YYYY-MM-DD', the next one on or after `today` when no year is given. */
function resolveDate(d: number, m: number, y: number | null, today: string): string | null {
  const make = (year: number) => `${year}-${pad(m)}-${pad(d)}`;
  const thisYear = Number(today.slice(0, 4));
  const candidate = y !== null ? make(y < 100 ? 2000 + y : y) : make(thisYear);
  if (!isDay(candidate)) return null;
  return y === null && candidate < today ? make(thisYear + 1) : candidate;
}

/** Blanks `[start, end)` in both strings and returns the match, so later matchers do not see it again. */
class Line {
  constructor(
    public raw: string,
    public low: string,
  ) {}

  take(re: RegExp): RegExpExecArray | null {
    const m = re.exec(this.low);
    if (!m) return null;
    const blank = (s: string) =>
      s.slice(0, m.index) + ' '.repeat(m[0].length) + s.slice(m.index + m[0].length);
    this.raw = blank(this.raw);
    this.low = blank(this.low);
    return m;
  }
}

export function parseQuickAdd(text: string, today: string): QuickAdd {
  const line = new Line(text.normalize('NFC'), fold(text.normalize('NFC')));
  const out: QuickAdd = { title: '', dueOn: null, dueTime: null, priority: null, people: [], project: null };

  // ---- priority, people, date and time first: they may come after the project too ("#devis demain") ----
  const prio = line.take(/(?<![\w])!(urgente?|haute|high|normale?|basse|low)\b/);
  if (prio) out.priority = PRIORITY[prio[1]] ?? null;
  for (let m = line.take(PERSON); m; m = line.take(PERSON)) {
    const start = m.index + 1;
    // `line.take` blanked the span; read the original word from the untouched text
    out.people.push(text.normalize('NFC').slice(start, start + m[1].length));
  }
  out.dueOn = takeDate(line, today);
  const t = line.take(/(?:\ba\s+)?\b([01]?\d|2[0-3])\s*(?:h\s*([0-5]\d)?|:([0-5]\d))\b/);
  if (t) out.dueTime = `${pad(Number(t[1]))}:${t[2] ?? t[3] ?? '00'}`;

  // ---- the project: everything after `#` that is left ----
  const hash = line.low.indexOf('#');
  if (hash >= 0) {
    out.project =
      line.raw
        .slice(hash + 1)
        .replace(/\s+/g, ' ')
        .trim() || null;
    line.raw = line.raw.slice(0, hash);
  }

  out.title = line.raw.replace(/\s+/g, ' ').trim();
  return out;
}

function takeDate(line: Line, today: string): string | null {
  let m = line.take(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return isDay(m[0]) ? m[0] : null;

  m = line.take(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (m) return resolveDate(Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : null, today);

  m = line.take(new RegExp(`(?:\\ble\\s+)?\\b(\\d{1,2})(?:er)?\\s+(${monthAlt})\\b\\.?(?:\\s+(\\d{4}))?`));
  if (m) return resolveDate(Number(m[1]), MONTHS[m[2]], m[3] ? Number(m[3]) : null, today);

  if (line.take(/\bapres[- ]demain\b/)) return addDays(today, 2);
  if (line.take(/\b(demain|tomorrow)\b/)) return addDays(today, 1);
  if (line.take(/\b(aujourd['\u2019]?hui|ajd|today)\b/)) return today;

  m = line.take(/\b(?:dans|in)\s+(\d+)\s+(jours?|semaines?|mois|days?|weeks?|months?)\b/);
  if (m) {
    const n = Number(m[1]);
    if (/^(mois|month)/.test(m[2])) return addMonths(today, n);
    return addDays(today, /^(semaine|week)/.test(m[2]) ? 7 * n : n);
  }

  m = line.take(new RegExp(`\\b(${dayAlt})\\b(?:\\s+(?:prochain|next))?`));
  if (m) {
    const ahead = (DAYS[m[1]] - weekday(today) + 7) % 7;
    return addDays(today, ahead === 0 ? 7 : ahead);
  }
  return null;
}

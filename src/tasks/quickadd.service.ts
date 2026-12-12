import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';
import type { Lens } from '../access';
import { Clock } from '../clock';
import { Peers } from '../peers';
import { parseQuickAdd } from '../quickadd';
import { dayInZone } from '../util';

interface Person {
  id: string;
  name: string;
  email?: string;
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Does the word start the name, any of its words, or the part of the address before the `@`? */
const matches = (p: Person, word: string): boolean => {
  const w = fold(word);
  const parts = [...fold(p.name).split(/[\s'-]+/), fold(p.email ?? '').split('@')[0]];
  return parts.some((x) => x.startsWith(w));
};

/**
 * "Relancer Verdier demain @Karim #devis": the words are read by the pure parser, this finds who `@Karim` is
 * (ID's directory, asked with the caller's token; what the events taught us when ID does not answer) and which
 * project `#devis` is (one the caller may edit). It creates nothing.
 */
@Injectable()
export class QuickAddService {
  constructor(
    private readonly db: Db,
    private readonly peers: Peers,
    private readonly clock: Clock,
  ) {}

  private async people(word: string, token?: string): Promise<Person[]> {
    try {
      const res = await this.peers.call<Array<Person & { disabled?: boolean }>>(
        'id',
        token,
        'GET',
        `/api/users?q=${encodeURIComponent(word)}`,
      );
      if (res.status === 200 && Array.isArray(res.body)) return res.body.filter((u) => !u.disabled);
    } catch {
      // ID did not answer: the names the events taught us will do
    }
    const { rows } = await this.db.query<{ user_id: string; name: string; email: string | null }>(
      'SELECT user_id, name, email FROM directory_users WHERE NOT disabled AND (name ILIKE $1 OR email ILIKE $1)',
      [`%${word}%`],
    );
    return rows.map((r) => ({ id: r.user_id, name: r.name, email: r.email ?? undefined }));
  }

  async parse(lens: Lens, body: { text: string; timezone?: string }, token?: string) {
    const today = dayInZone(this.clock.now(), body.timezone ?? this.clock.timezone);
    const q = parseQuickAdd(body.text, today);
    const ambiguous: Array<{ token: string; candidates: Array<{ id: string; name: string }> }> = [];
    let assigneeId: string | null = null;
    for (const word of q.people) {
      const found = (await this.people(word, token)).filter((p) => matches(p, word));
      if (found.length === 1 && assigneeId === null) assigneeId = found[0].id;
      else if (found.length > 1)
        ambiguous.push({ token: `@${word}`, candidates: found.map((p) => ({ id: p.id, name: p.name })) });
    }
    let projectId: string | null = null;
    let title = q.title;
    if (q.project) {
      const hit = await this.project(lens, q.project);
      if (hit) {
        projectId = hit.id;
        // Words after the project's name were not part of it: they belong to the title.
        if (hit.rest) title = `${title} ${hit.rest}`.trim();
      }
    }
    return {
      title,
      dueOn: q.dueOn,
      dueTime: q.dueTime,
      assigneeId,
      projectId,
      priority: q.priority,
      ambiguous,
    };
  }

  /** The project the words name, among those the caller may edit: the longest name that starts them. */
  private async project(lens: Lens, words: string): Promise<{ id: string; rest: string } | null> {
    const ids = [...(await lens.editable())];
    if (!ids.length) return null;
    const { rows } = await this.db.query<{ id: string; name: string }>(
      "SELECT id, name FROM projects WHERE id = ANY($1::uuid[]) AND status <> 'archived' AND kind <> 'personal'",
      [ids],
    );
    const w = fold(words).trim();
    const whole = rows.filter((r) => w === fold(r.name) || w.startsWith(`${fold(r.name)} `));
    if (whole.length) {
      const best = whole.sort((a, b) => b.name.length - a.name.length)[0];
      return { id: best.id, rest: words.trim().slice(best.name.length).trim() };
    }
    // Still typing: "Chantier" names "Chantier Verdier 2027" when nothing else starts with it.
    const typing = rows.filter((r) => fold(r.name).startsWith(w));
    return typing.length === 1 ? { id: typing[0].id, rest: '' } : null;
  }
}

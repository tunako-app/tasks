import { ForbiddenException, Injectable } from '@nestjs/common';
import { Apps, Db } from '@tunako/nest';
import type { Lens } from '../access';
import { Clock } from '../clock';
import { DEFAULT_NAMES } from '../model';
import { asBody, bad, bool, newId, oneOf, type Queryable, strings } from '../util';

export interface AdminSettings {
  archiveRetentionMonths: number | null;
  customStatuses: boolean;
  projectVisibility: 'everyone' | 'invitation';
  projectCreation: { who: 'everyone' | 'groups'; teamIds?: string[] };
  offerChatChannel: boolean;
  offerDriveFolder: boolean;
  handoverOnDeparture: boolean;
  notifyOnDisabledAccounts: boolean;
  externalAssignees: boolean;
}

export const DEFAULT_SETTINGS: AdminSettings = {
  archiveRetentionMonths: 24,
  customStatuses: true,
  projectVisibility: 'invitation',
  projectCreation: { who: 'everyone' },
  offerChatChannel: true,
  offerDriveFolder: true,
  handoverOnDeparture: true,
  notifyOnDisabledAccounts: true,
  externalAssignees: false,
};

/** The admin settings (one JSON row) and the journal of what has no event: settings, purges, handovers. */
@Injectable()
export class SettingsService {
  constructor(
    private readonly db: Db,
    private readonly apps: Apps,
    private readonly clock: Clock,
  ) {}

  async get(): Promise<AdminSettings> {
    const { rows } = await this.db.query<{ value: Partial<AdminSettings> }>(
      "SELECT value FROM settings WHERE key = 'admin'",
    );
    return { ...DEFAULT_SETTINGS, ...(rows[0]?.value ?? {}), externalAssignees: false };
  }

  /** What the web needs: the rules the caller must follow, and the caller's own project creation right. */
  async config(lens: Lens) {
    const s = await this.get();
    return {
      canCreateProject: await this.mayCreateProject(lens, s),
      customStatuses: s.customStatuses,
      timezone: this.clock.timezone,
      projectVisibility: s.projectVisibility,
      offerChatChannel: s.offerChatChannel && this.apps.isEnabled('chat'),
      offerDriveFolder: s.offerDriveFolder && this.apps.isEnabled('drive'),
      archiveRetentionMonths: s.archiveRetentionMonths,
      defaultStatusNames: DEFAULT_NAMES,
    };
  }

  /** A project or a team list follows the admin rule: everybody, or the members of chosen ID groups. */
  async mayCreateProject(lens: Lens, s?: AdminSettings): Promise<boolean> {
    const rule = (s ?? (await this.get())).projectCreation;
    if (rule.who === 'everyone' || lens.isAdmin()) return true;
    for (const id of rule.teamIds ?? []) if (await lens.inTeam(id)) return true;
    return false;
  }

  requireAdmin(lens: Lens): void {
    if (!lens.isAdmin()) throw new ForbiddenException('only an administrator may do this');
  }

  async put(lens: Lens, raw: unknown, dryRun: boolean) {
    this.requireAdmin(lens);
    const b = asBody(raw);
    const months = b.archiveRetentionMonths;
    if (months === undefined) bad('archiveRetentionMonths is required (null for never)');
    if (months !== null && (!Number.isInteger(months) || (months as number) < 1))
      bad('archiveRetentionMonths must be a whole number of months, 1 or more, or null');
    const creation = asBody(b.projectCreation ?? bad('projectCreation is required'));
    const next: AdminSettings = {
      archiveRetentionMonths: months as number | null,
      customStatuses: bool(b, 'customStatuses') ?? bad('customStatuses is required'),
      projectVisibility: oneOf(b, 'projectVisibility', ['everyone', 'invitation'] as const, true) as never,
      projectCreation: {
        who: oneOf(creation, 'who', ['everyone', 'groups'] as const, true) as never,
        teamIds: strings(creation, 'teamIds') ?? [],
      },
      offerChatChannel: bool(b, 'offerChatChannel') ?? bad('offerChatChannel is required'),
      offerDriveFolder: bool(b, 'offerDriveFolder') ?? bad('offerDriveFolder is required'),
      handoverOnDeparture: bool(b, 'handoverOnDeparture') ?? bad('handoverOnDeparture is required'),
      notifyOnDisabledAccounts:
        bool(b, 'notifyOnDisabledAccounts') ?? bad('notifyOnDisabledAccounts is required'),
      externalAssignees: false,
    };
    const wouldPurge = await this.countPurgeable(next.archiveRetentionMonths);
    if (dryRun) return { ...next, wouldPurge };
    const before = await this.get();
    await this.db.tx(async (c) => {
      await c.query(
        `INSERT INTO settings (key, value) VALUES ('admin', $1) ON CONFLICT (key) DO UPDATE SET value = $1`,
        [JSON.stringify(next)],
      );
      // Turning custom names off puts every project back to the default names.
      if (!next.customStatuses && before.customStatuses)
        await c.query("UPDATE projects SET status_names = '{}'");
      await this.journal(c, 'settings.changed', lens.userId, null, { before, after: next });
    });
    return next;
  }

  /** How many archived projects the retention (in months, null = never) would delete now. */
  async countPurgeable(months: number | null): Promise<number> {
    if (months === null) return 0;
    const { rows } = await this.db.query<{ n: string }>(
      "SELECT count(*) AS n FROM projects WHERE status = 'archived' AND archived_at < now() - make_interval(months => $1)",
      [months],
    );
    return Number(rows[0].n);
  }

  async journal(
    db: Queryable,
    type: string,
    actorId: string,
    subject: string | null,
    detail: Record<string, unknown> = {},
  ): Promise<void> {
    await db.query('INSERT INTO audit (id, type, actor_id, subject, detail) VALUES ($1, $2, $3, $4, $5)', [
      newId(),
      type,
      actorId,
      subject,
      JSON.stringify(detail),
    ]);
  }

  async audit(
    lens: Lens,
    q: { type?: string; actorId?: string; from?: string; to?: string; limit?: string; cursor?: string },
  ) {
    this.requireAdmin(lens);
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50));
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace('$', `$${params.length}`));
    };
    if (q.type) add('type = $', q.type);
    if (q.actorId) add('actor_id = $', q.actorId);
    if (q.from) add('at >= $', q.from);
    if (q.to) add('at <= $', q.to);
    if (q.cursor) add('at < $', q.cursor);
    params.push(limit + 1);
    const { rows } = await this.db.query<{
      id: string;
      at: Date;
      type: string;
      actor_id: string;
      subject: string | null;
      detail: Record<string, unknown>;
    }>(
      `SELECT id, at, type, actor_id, subject, detail FROM audit ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY at DESC LIMIT $${params.length}`,
      params,
    );
    const page = rows.slice(0, limit);
    return {
      items: page.map((r) => ({
        id: r.id,
        at: r.at.toISOString(),
        type: r.type,
        actorId: r.actor_id,
        subject: r.subject,
        detail: r.detail,
      })),
      nextCursor: rows.length > limit ? page[page.length - 1].at.toISOString() : null,
    };
  }
}

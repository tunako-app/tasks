import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Db, Outbox } from '@tunako/nest';
import { Access } from './access';
import { SettingsService } from './admin/settings.service';
import { Clock } from './clock';
import { LifecycleService } from './lifecycle/lifecycle.service';
import { type ProjectRow, type TaskRow } from './model';
import { ProjectsService } from './projects/projects.service';
import { Urns } from './urns';
import { addDays, zonedInstant } from './util';

const EVERY_MS = 60 * 1000;

/**
 * What happens with the passing of time: reminders, the retention of archived projects, departures whose date
 * came. No cron library and no lock: every step is idempotent (a reminder is stamped on its task), so two
 * instances running it at once do no harm. Set `TASKS_JOBS=off` to stop the timer.
 */
@Injectable()
export class Jobs implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Jobs');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly projects: ProjectsService,
    private readonly lifecycle: LifecycleService,
    private readonly urns: Urns,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.TASKS_JOBS === 'off') return;
    // Heals the OpenFGA tuples (written after commit) and runs the first pass without holding the boot.
    void this.access.reconcileTuples().catch((err) => this.log.error(`tuples: ${(err as Error).message}`));
    const tick = async () => {
      await this.run().catch((err) => this.log.error(`job failed: ${(err as Error).message}`));
      this.timer = setTimeout(tick, EVERY_MS);
      this.timer.unref();
    };
    this.timer = setTimeout(tick, 1000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  async run(): Promise<void> {
    await this.lifecycle.runPendingDepartures();
    await this.remind();
    await this.purge();
  }

  // ---- reminders ----

  /** When a reminder fires, and how many minutes it is before the task is due. Null when it has nothing to count from. */
  fireAt(t: Pick<TaskRow, 'due_on' | 'due_time' | 'reminder'>): { at: Date; minutesBefore: number } | null {
    if (!t.due_on || !t.reminder) return null;
    const tz = this.clock.timezone;
    const due = zonedInstant(t.due_on, t.due_time ?? '00:00', tz);
    const r = t.reminder;
    const at =
      r.daysBefore !== undefined
        ? zonedInstant(addDays(t.due_on, -r.daysBefore), r.atTime ?? '09:00', tz)
        : new Date(due.getTime() - (r.minutesBefore ?? 0) * 60_000);
    return { at, minutesBefore: Math.max(0, Math.round((due.getTime() - at.getTime()) / 60_000)) };
  }

  /** Publishes `task.reminded` once per task and due date, for the open tasks whose reminder time came. */
  async remind(): Promise<number> {
    const now = this.clock.now();
    const { rows } = await this.db.query<TaskRow>(
      `SELECT * FROM tasks WHERE reminder IS NOT NULL AND due_on IS NOT NULL AND status <> 'done' AND assignee_id IS NOT NULL
         AND assignee_disabled = false AND due_on >= $1::date - 1`,
      [this.clock.today()],
    );
    let sent = 0;
    for (const t of rows) {
      const fire = this.fireAt(t);
      const stamp = `${t.due_on}|${t.due_time ?? ''}`;
      if (!fire || fire.at > now || t.reminded_for === stamp) continue;
      await this.db.tx(async (tx) => {
        const { rowCount } = await tx.query(
          'UPDATE tasks SET reminded_for = $2 WHERE id = $1 AND reminded_for IS DISTINCT FROM $2',
          [t.id, stamp],
        );
        if (!rowCount) return;
        await this.outbox.add(
          tx,
          'app.tunako.tasks.task.reminded',
          this.urns.task(t.id),
          {
            taskUrn: this.urns.task(t.id),
            title: t.title,
            assigneeId: t.assignee_id as string,
            dueOn: t.due_on as string,
            dueTime: t.due_time,
            minutesBefore: fire.minutesBefore,
            refs: [],
          },
          'system',
        );
        sent++;
      });
    }
    return sent;
  }

  // ---- retention ----

  /** Deletes the archived projects whose retention passed, each with its tasks. */
  async purge(): Promise<number> {
    const months = (await this.settings.get()).archiveRetentionMonths;
    if (months === null) return 0;
    const { rows } = await this.db.query<ProjectRow>(
      "SELECT * FROM projects WHERE status = 'archived' AND archived_at < $1::timestamptz - make_interval(months => $2)",
      [this.clock.now(), months],
    );
    for (const p of rows) await this.projects.purge(p, 'system');
    return rows.length;
  }
}

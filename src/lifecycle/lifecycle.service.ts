import { Injectable, Logger } from '@nestjs/common';
import type { PeopleEmployeeJoinedData, PeopleEmployeeLeftData } from '@tunako/contracts';
import { Db, Outbox } from '@tunako/nest';
import { Access, Effects, type Member } from '../access';
import { SettingsService } from '../admin/settings.service';
import { Clock } from '../clock';
import { tr } from '../i18n';
import { type ProjectRow, type Tx } from '../model';
import { ProjectsService } from '../projects/projects.service';
import { type TemplateRow, TemplatesService } from '../templates/templates.service';
import { Urns } from '../urns';
import { HandoverService } from './handover.service';

type Phase = 'arrival' | 'departure';

const idOf = (urn: string) => urn.split(':').slice(-1)[0];

/**
 * What People's arrivals and departures do in Tasks. An arrival makes a project from the arrival template
 * (the dates counted from the start date, the roles resolved: HR, IT, the manager); a departure hands the
 * open tasks to whoever People names (`successors.tasks`, else nobody: the admin does it) and applies the
 * departure template. Each reports back to People with `tasks.lifecycle.reported`.
 */
@Injectable()
export class LifecycleService {
  private readonly log = new Logger('Lifecycle');

  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly access: Access,
    private readonly templates: TemplatesService,
    private readonly projects: ProjectsService,
    private readonly handover: HandoverService,
    private readonly settings: SettingsService,
    private readonly urns: Urns,
    private readonly clock: Clock,
  ) {}

  private async report(
    tx: Tx,
    employeeUrn: string,
    phase: Phase,
    status: 'done' | 'failed',
    reason: string | null,
    urns: Record<string, string> = {},
  ) {
    await this.outbox.add(
      tx,
      'app.tunako.tasks.lifecycle.reported',
      employeeUrn,
      { employeeUrn, phase, status, reason, urns, refs: [] },
      'system',
    );
  }

  /** The project already made for this record and phase: a retried event (new id) finds it instead of another. */
  private async existing(employeeUrn: string, phase: Phase): Promise<ProjectRow | null> {
    const { rows } = await this.db.query<ProjectRow>(
      'SELECT * FROM projects WHERE source_urn = $1 AND purpose = $2',
      [employeeUrn, phase],
    );
    return rows[0] ?? null;
  }

  // ---- arrival ----

  async arrival(d: PeopleEmployeeJoinedData): Promise<void> {
    const found = await this.existing(d.employeeUrn, 'arrival');
    if (found) return;
    const template = await this.templates.appliedBy('people.employee.joined');
    if (!template) {
      await this.db.tx((tx) =>
        this.report(tx, d.employeeUrn, 'arrival', 'failed', 'no arrival template: an admin deleted it'),
      );
      return;
    }
    const manager = d.managerId ? await this.templates.userOfEmployee(d.managerId) : null;
    const made = await this.makeProject({
      template,
      employeeUrn: d.employeeUrn,
      phase: 'arrival',
      name: tr('fr', 'arrivalProject')(d.name),
      anchor: d.startDate,
      startDate: d.startDate,
      endDate: null,
      managerUserId: manager,
      subjectUserId: d.userId,
    });
    await this.db.tx((tx) =>
      made.error
        ? this.report(tx, d.employeeUrn, 'arrival', 'failed', made.error)
        : this.report(tx, d.employeeUrn, 'arrival', 'done', null, {
            arrivalProject: this.urns.project(made.projectId as string),
          }),
    );
  }

  /**
   * Makes the checklist project of an arrival or a departure, in its own transaction. Roles that cannot be
   * resolved leave their tasks without an assignee (the admin sees them): only a project with nobody to own it fails.
   */
  private async makeProject(o: {
    template: TemplateRow;
    employeeUrn: string;
    phase: Phase;
    name: string;
    anchor: string;
    startDate: string | null;
    endDate: string | null;
    managerUserId: string | null;
    subjectUserId: string | null;
  }): Promise<{ projectId?: string; error?: string }> {
    const roles = await this.templates.resolveRoles(o.template.body, {
      managerUserId: o.managerUserId,
      subjectUserId: o.subjectUserId,
    });
    const people = [...new Set([...roles.values()].filter((u): u is string => !!u))];
    const owner = o.managerUserId ?? roles.get('hr') ?? people[0];
    if (!owner)
      return {
        error: 'nobody could be found to own the checklist project (no manager, HR or administrator)',
      };
    const expanded = await this.templates.expand(o.template.body, o.anchor, roles);
    const members: Member[] = people
      .filter((u) => u !== owner)
      .map((u) => ({ subjectType: 'user', subjectId: u, role: 'editor' }));
    const fx = new Effects();
    const project = await this.db.tx((tx) =>
      this.projects.insert(
        tx,
        fx,
        {
          name: o.name,
          kind: 'project',
          ownerId: owner,
          startDate: o.startDate,
          endDate: o.endDate,
          members,
          templateId: o.template.id,
          sourceUrn: o.employeeUrn,
          purpose: o.phase,
          sections: o.template.body.sections,
          labels: o.template.body.labels,
          tasks: expanded.map((e) => ({
            title: e.title,
            description: e.task.description,
            sectionName: e.sectionName,
            dueOn: e.dueOn,
            assigneeId: e.assigneeId,
            priority: e.task.priority,
            labels: e.task.labels,
            checklist: e.task.checklist,
          })),
        },
        'system',
      ),
    );
    await this.access.apply(fx);
    await this.templates.markUsed(o.template.id);
    return { projectId: project.id };
  }

  // ---- departure ----

  async departure(d: PeopleEmployeeLeftData): Promise<void> {
    const to = d.successors?.tasks ?? null;
    const settings = await this.settings.get();
    let failed: string | null = null;
    let handedNow = false;

    const template = await this.templates.appliedBy('people.employee.left');
    if (template && !(await this.existing(d.employeeUrn, 'departure'))) {
      const name = d.userId ? await this.nameOf(d.userId) : null;
      const made = await this.makeProject({
        template,
        employeeUrn: d.employeeUrn,
        phase: 'departure',
        name: tr('fr', 'departureProject')(name ?? idOf(d.employeeUrn)),
        anchor: d.endDate,
        startDate: null,
        endDate: d.endDate,
        managerUserId: to,
        subjectUserId: d.userId,
      });
      if (made.error) failed = made.error;
    }

    if (d.userId) {
      if (!settings.handoverOnDeparture)
        failed ??= 'the automatic handover is off: hand the tasks over by hand';
      else if (!to) failed ??= 'no successor was designated for Tasks';
      else {
        // A scheduled departure hands over at its date, not when it is recorded.
        const at =
          !d.immediate && d.endsAt && new Date(d.endsAt).getTime() > this.clock.now().getTime()
            ? new Date(d.endsAt)
            : null;
        if (at) {
          await this.db.query(
            `INSERT INTO pending_departures (employee_urn, from_user_id, to_user_id, run_at) VALUES ($1,$2,$3,$4)
             ON CONFLICT (employee_urn) DO UPDATE SET to_user_id = $3, run_at = $4`,
            [d.employeeUrn, d.userId, to, at],
          );
        } else {
          await this.handover.handOver(d.userId, to, 'departure', 'system');
          handedNow = true;
        }
      }
    } else handedNow = true;
    // A handover waiting for its date is reported when it runs; the rest is reported now.
    if (handedNow || failed) await this.reportDeparture(d.employeeUrn, failed);
  }

  private async reportDeparture(employeeUrn: string, failed: string | null) {
    await this.db.tx((tx) => this.report(tx, employeeUrn, 'departure', failed ? 'failed' : 'done', failed));
  }

  private async nameOf(userId: string): Promise<string | null> {
    const { rows } = await this.db.query<{ name: string }>(
      'SELECT name FROM directory_users WHERE user_id = $1',
      [userId],
    );
    return rows[0]?.name ?? null;
  }

  /** The departures whose date came: the handover runs and People is told. */
  async runPendingDepartures(): Promise<number> {
    const { rows } = await this.db.query<{ employee_urn: string; from_user_id: string; to_user_id: string }>(
      'SELECT employee_urn, from_user_id, to_user_id FROM pending_departures WHERE run_at <= $1',
      [this.clock.now()],
    );
    for (const r of rows) {
      try {
        await this.handover.handOver(r.from_user_id, r.to_user_id, 'departure', 'system');
        await this.db.query('DELETE FROM pending_departures WHERE employee_urn = $1', [r.employee_urn]);
        await this.reportDeparture(r.employee_urn, null);
      } catch (err) {
        this.log.error(`handover of ${r.employee_urn} failed: ${(err as Error).message}`);
      }
    }
    return rows.length;
  }
}

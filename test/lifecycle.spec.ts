import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { project, startTasks, type TestTasks, task } from './helpers';

let t: TestTasks;
const EMP = (id: string) => `urn:tunako:acme:people:employee:${id}`;

beforeAll(async () => {
  t = await startTasks();
  await t.seedOrg(['sofia', 'hana', 'root', 'thomas', 'karim', 'ines', 'paul'], {
    hr: ['hana'],
    admin: ['root'],
  });
  // People's records: who is who, and whose manager (the `person` and `manager` tuples People writes).
  await t.grant([
    { user: 'user:sofia', relation: 'person', object: 'employee:e-sofia' },
    { user: 'user:ines', relation: 'person', object: 'employee:e-ines' },
    { user: 'user:sofia', relation: 'manager', object: 'employee:e-ines' },
  ]);
  // ID's account of the newcomer: the name Tasks keeps for the departure project.
  await t.publish('app.tunako.id.user.created', 'urn:tunako:acme:id:user:thomas', {
    userUrn: 'urn:tunako:acme:id:user:thomas',
    userId: 'thomas',
    name: 'Thomas Girard',
    email: 'thomas@example.com',
    kind: 'person',
    status: 'active',
    employeeUrn: EMP('e-thomas'),
    refs: [],
  });
  await t.drained();
});
afterAll(() => t.stop());

const joined = (over: Record<string, unknown> = {}) => ({
  employeeUrn: EMP('e-ines'),
  userId: null,
  name: 'Inès Garnier',
  jobTitle: 'Commerciale',
  teamUrn: null,
  managerId: 'e-sofia',
  startDate: '2027-01-04',
  refs: [],
  ...over,
});

describe('the arrival template', () => {
  it('is in the list from the first boot, and previews real dates before anything is created', async () => {
    const list = (await t.get('sofia', '/api/templates?purpose=arrival')).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      name: 'Arrivée d’un salarié',
      purpose: 'arrival',
      anchor: 'arrival',
      appliedBy: 'people.employee.joined',
    });
    expect(list[0].tasks).toHaveLength(11);

    const preview = await t.post('sofia', `/api/templates/${list[0].id}/preview`, {
      anchorDate: '2027-01-04',
      subjectUserId: 'ines',
    });
    expect(preview.status).toBe(200);
    expect(preview.body.roles).toEqual([
      { key: 'hr', label: 'RH', userId: 'hana' },
      { key: 'it', label: 'IT', userId: 'root' },
      { key: 'manager', label: 'Manager', userId: 'sofia' },
    ]);
    const byTitle = Object.fromEntries(preview.body.tasks.map((x: any) => [x.title, x]));
    expect(byTitle['Envoyer le contrat et la liste des pièces à fournir']).toMatchObject({
      dueOn: '2026-12-21',
      assigneeId: 'hana',
      sectionName: 'RH',
      weekend: false,
    });
    expect(byTitle['Créer le compte Tunako et la messagerie'].dueOn).toBe('2026-12-30');
    expect(byTitle['Bilan de fin de période d’essai'].dueOn).toBe('2027-02-03');
    // a weekend is flagged, never moved
    const tue = await t.post('sofia', `/api/templates/${list[0].id}/preview`, {
      anchorDate: '2027-01-05',
      subjectUserId: 'ines',
    });
    expect(
      tue.body.tasks.find((x: any) => x.title === 'Faire le point de fin de première semaine'),
    ).toMatchObject({ dueOn: '2027-01-09', weekend: true });
    expect(tue.body.tasks.filter((x: any) => x.weekend)).toHaveLength(1);
    // a role nobody can fill is a 400
    expect(
      (await t.post('sofia', `/api/templates/${list[0].id}/preview`, { anchorDate: '2027-01-04' })).status,
    ).toBe(400);
    expect(
      (
        await t.post('sofia', `/api/templates/${list[0].id}/preview`, {
          anchorDate: '2027-01-04',
          roles: { manager: 'paul' },
        })
      ).status,
    ).toBe(200);
  });
});

describe('an arrival (people.employee.joined)', () => {
  it('makes the checklist project from the template, with the people, the dates and the events', async () => {
    await t.publish('app.tunako.people.employee.joined', EMP('e-ines'), joined());
    await t.drained();
    const { rows } = await t.db.query("SELECT * FROM projects WHERE purpose = 'arrival'");
    expect(rows).toHaveLength(1);
    const p = (await t.get('sofia', `/api/projects/${rows[0].id}`)).body;
    expect(p).toMatchObject({
      name: 'Arrivée Inès Garnier',
      ownerId: 'sofia',
      role: 'owner',
      sourceUrn: EMP('e-ines'),
      progress: { total: 11, done: 0, overdue: 0 },
    });
    expect(p.sections.map((s: any) => s.name)).toEqual(['RH', 'IT', 'Manager']);
    const tasks = (await t.get('sofia', `/api/tasks?projectId=${p.id}&limit=50`)).body.items;
    expect(tasks).toHaveLength(11);
    const by = (title: string) => tasks.find((x: any) => x.title === title);
    expect(by('Faire la déclaration préalable à l’embauche (DPAE)')).toMatchObject({
      assigneeId: 'hana',
      dueOn: '2026-12-30',
      createdBy: 'system',
    });
    expect(by('Installer et configurer le poste')).toMatchObject({ assigneeId: 'root', dueOn: '2026-12-31' });
    expect(by('Accueillir la personne et présenter l’équipe')).toMatchObject({
      assigneeId: 'sofia',
      dueOn: '2027-01-04',
    });
    // HR is on the project, and sees "Mes tâches" with them
    expect((await t.get('hana', `/api/projects/${p.id}`)).body.role).toBe('editor');
    expect((await t.get('hana', '/api/my/tasks')).body.upcoming.length).toBe(3);

    const created = (await t.outbox('app.tunako.tasks.project.created')).find(
      (e) => e.data.purpose === 'arrival',
    );
    expect(created?.data).toMatchObject({
      projectUrn: p.urn,
      kind: 'project',
      ownerId: 'sofia',
      sourceUrn: EMP('e-ines'),
      purpose: 'arrival',
    });
    expect(created?.data.templateId).toBeTruthy();
    // The project is announced before its tasks: Notes builds the arrival checklist page from `project.created`, and
    // the lines of that page are the task events that follow it.
    const all = (await t.outbox()).map((e) => e.type);
    const projectAt = all.indexOf('app.tunako.tasks.project.created');
    expect(projectAt).toBeGreaterThanOrEqual(0);
    expect(all.slice(0, projectAt)).not.toContain('app.tunako.tasks.task.created');
    expect(all.slice(projectAt)).toContain('app.tunako.tasks.task.created');
    const assigned = (await t.outbox('app.tunako.tasks.task.assigned')).filter(
      (e) => e.data.reason === 'template',
    );
    expect(assigned).toHaveLength(11);
    expect(assigned[0].actor).toBe('system');
    const report = (await t.outbox('app.tunako.tasks.lifecycle.reported')).at(-1);
    expect(report?.subject).toBe(EMP('e-ines'));
    expect(report?.data).toEqual({
      employeeUrn: EMP('e-ines'),
      phase: 'arrival',
      status: 'done',
      reason: null,
      urns: { arrivalProject: p.urn },
      refs: [],
    });
    expect((await t.get('sofia', '/api/templates?purpose=arrival')).body[0].usedCount).toBe(1);
  });

  it('is idempotent: a retry with a new event id makes nothing twice', async () => {
    await t.publish('app.tunako.people.employee.joined', EMP('e-ines'), joined());
    await t.drained();
    const { rows } = await t.db.query("SELECT count(*) AS n FROM projects WHERE purpose = 'arrival'");
    expect(Number(rows[0].n)).toBe(1);
    expect(
      (await t.outbox('app.tunako.tasks.lifecycle.reported')).filter((e) => e.data.phase === 'arrival'),
    ).toHaveLength(1);
  });

  it('leaves the tasks of a role nobody holds without an assignee, and fails with nobody to own it', async () => {
    // no manager known and the template's HR and admin exist: the HR owns it
    await t.publish(
      'app.tunako.people.employee.joined',
      EMP('e-paul'),
      joined({ employeeUrn: EMP('e-paul'), name: 'Paul Roux', managerId: null }),
    );
    await t.drained();
    const { rows } = await t.db.query('SELECT owner_id FROM projects WHERE source_urn = $1', [EMP('e-paul')]);
    expect(rows[0].owner_id).toBe('hana');
    const tasks = (
      await t.db.query(
        'SELECT assignee_id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.source_urn = $1',
        [EMP('e-paul')],
      )
    ).rows;
    expect(tasks.filter((x) => x.assignee_id === null)).toHaveLength(4);
  });

  it('is refused by an admin who deleted the template: People is told it failed', async () => {
    const [arrival] = (await t.get('root', '/api/templates?purpose=arrival')).body;
    expect((await t.del('sofia', `/api/templates/${arrival.id}`)).status).toBe(403);
    expect((await t.del('root', `/api/templates/${arrival.id}`)).status).toBe(204);
    await t.publish(
      'app.tunako.people.employee.joined',
      EMP('e-late'),
      joined({ employeeUrn: EMP('e-late'), name: 'Retardataire' }),
    );
    await t.drained();
    const report = (await t.outbox('app.tunako.tasks.lifecycle.reported')).at(-1);
    expect(report?.data).toMatchObject({ employeeUrn: EMP('e-late'), phase: 'arrival', status: 'failed' });
    expect(report?.data.reason).toMatch(/template/);
  });
});

describe('templates', () => {
  it('are made from nothing or from a project, personal or for the organization', async () => {
    const p = await project(t, 'sofia', { name: 'Chantier client', startDate: '2026-12-01' });
    const pose = (await t.post('sofia', `/api/projects/${p.id}/sections`, { name: 'Pose' })).body;
    await task(t, 'sofia', {
      title: 'Relevé de cotes',
      projectId: p.id,
      sectionId: pose.id,
      dueOn: '2026-12-08',
      checklist: ['Mètre'],
    });
    await task(t, 'sofia', { title: 'Réception', projectId: p.id, dueOn: '2026-12-01' });
    const tpl = await t.post('sofia', '/api/templates', {
      name: 'Chantier type',
      scope: 'personal',
      fromProjectId: p.id,
    });
    expect(tpl.status).toBe(201);
    expect(tpl.body.tasks).toMatchObject([
      { title: 'Réception', dueOffsetDays: 0 },
      { title: 'Relevé de cotes', sectionName: 'Pose', dueOffsetDays: 7, checklist: ['Mètre'] },
    ]);
    // only its owner, and only an admin for the organization
    expect((await t.get('karim', `/api/templates/${tpl.body.id}`)).status).toBe(403);
    expect(
      (await t.post('sofia', '/api/templates', { name: 'Pour tous', scope: 'organization' })).status,
    ).toBe(403);
    expect(
      (await t.post('root', '/api/templates', { name: 'Pour tous', scope: 'organization' })).status,
    ).toBe(201);
    expect((await t.get('karim', '/api/templates')).body.map((x: any) => x.name)).toContain('Pour tous');

    // a project made from it: dates from its start date
    const made = await t.post('sofia', '/api/projects', {
      name: 'Chantier Morel',
      templateId: tpl.body.id,
      startDate: '2027-02-01',
    });
    expect(made.status).toBe(201);
    expect(made.body.templateId).toBe(tpl.body.id);
    const tasks = (await t.get('sofia', `/api/tasks?projectId=${made.body.id}&sort=due`)).body.items;
    expect(tasks.map((x: any) => [x.title, x.dueOn])).toEqual([
      ['Réception', '2027-02-01'],
      ['Relevé de cotes', '2027-02-08'],
    ]);
    expect(made.body.sections.map((s: any) => s.name)).toEqual(['Pose']);
    // the project does not follow its template afterwards
    await t.put('sofia', `/api/templates/${tpl.body.id}`, {
      name: 'Chantier type v2',
      scope: 'personal',
      tasks: [],
    });
    expect((await t.get('sofia', `/api/tasks?projectId=${made.body.id}`)).body.items).toHaveLength(2);
    // without its reference date a template is refused
    expect(
      (await t.post('sofia', '/api/projects', { name: 'Sans date', templateId: tpl.body.id })).status,
    ).toBe(400);
    expect(
      (
        await t.post('sofia', '/api/projects', {
          name: 'Inconnu',
          templateId: '00000000-0000-4000-8000-000000000000',
          startDate: '2027-01-01',
        })
      ).status,
    ).toBe(400);
  });
});

describe('a departure (people.employee.left)', () => {
  const left = (over: Record<string, unknown> = {}) => ({
    employeeUrn: EMP('e-thomas'),
    userId: 'thomas',
    endDate: '2026-12-11',
    immediate: true,
    successors: { tasks: 'karim' },
    refs: [],
    ...over,
  });

  it('hands the open tasks to the successor, announces the list and closes the personal lists', async () => {
    const devis = await project(t, 'sofia', {
      name: 'Devis 2026',
      members: [{ subjectType: 'user', subjectId: 'thomas', role: 'editor' }],
    });
    const mine = await project(t, 'thomas', { name: 'Liste personnelle', kind: 'personal' });
    const a = await task(t, 'thomas', {
      title: 'Relancer Verdier Menuiseries, devis v3',
      projectId: devis.id,
      assigneeId: 'thomas',
      dueOn: '2026-12-14',
    });
    const b = await task(t, 'thomas', { title: 'Une tâche perso', projectId: mine.id, assigneeId: 'thomas' });
    const c = await task(t, 'thomas', { title: 'Sans date' });
    const finished = await task(t, 'thomas', {
      title: 'Déjà faite',
      projectId: devis.id,
      assigneeId: 'thomas',
    });
    await t.post('thomas', `/api/tasks/${finished.id}/complete`);
    await t.publish('app.tunako.people.employee.left', EMP('e-thomas'), left());
    await t.drained();

    for (const x of [a, b, c]) {
      const got = await t.get('karim', `/api/tasks/${x.id}`);
      expect(got.body.assigneeId, `${x.title}: ${JSON.stringify(got)}`).toBe('karim');
    }
    expect((await t.get('sofia', `/api/tasks/${finished.id}`)).body.assigneeId).toBe('thomas');
    // the tasks of the personal list left it, and the list is closed
    expect((await t.get('karim', `/api/tasks/${b.id}`)).body.projectId).toBeNull();
    expect((await t.get('thomas', `/api/projects/${mine.id}`)).body.status).toBe('archived');
    expect(await t.fga.check('user:karim', 'viewer', `task:${a.id}`)).toBe(true);

    const done = (await t.outbox('app.tunako.tasks.handover.completed')).at(-1);
    expect(done?.subject).toBe('urn:tunako:acme:id:user:thomas');
    expect(done?.data).toMatchObject({
      fromUserId: 'thomas',
      toUserId: 'karim',
      reason: 'departure',
      count: 3,
    });
    expect(done?.data.tasks).toEqual(
      expect.arrayContaining([
        {
          taskUrn: a.urn,
          title: 'Relancer Verdier Menuiseries, devis v3',
          projectUrn: devis.urn,
          dueOn: '2026-12-14',
        },
        { taskUrn: b.urn, title: 'Une tâche perso', projectUrn: null, dueOn: null },
      ]),
    );
    const assigned = (await t.outbox('app.tunako.tasks.task.assigned')).filter(
      (e) => e.data.reason === 'departure',
    );
    expect(assigned).toHaveLength(3);
    expect(assigned[0].data).toMatchObject({
      assigneeId: 'karim',
      previousAssigneeId: 'thomas',
      assignedBy: 'system',
    });
    const report = (await t.outbox('app.tunako.tasks.lifecycle.reported'))
      .filter((e) => e.data.phase === 'departure')
      .at(-1);
    expect(report?.data).toMatchObject({ employeeUrn: EMP('e-thomas'), status: 'done', reason: null });
    // the departure checklist project, owned by the successor
    const dep = (await t.db.query("SELECT * FROM projects WHERE purpose = 'departure'")).rows[0];
    expect(dep).toMatchObject({ name: 'Départ Thomas Girard', owner_id: 'karim', end_date: '2026-12-11' });
    expect((await t.get('karim', `/api/tasks?projectId=${dep.id}&sort=due`)).body.items[0]).toMatchObject({
      dueOn: '2026-12-01',
    });

    const admin = (await t.get('root', '/api/admin/handovers')).body;
    expect(admin.items[0]).toMatchObject({
      fromUserId: 'thomas',
      toUserId: 'karim',
      reason: 'departure',
      count: 3,
    });
    expect(admin.items[0].tasks.map((x: any) => x.title)).toContain('Une tâche perso');
    expect((await t.get('sofia', '/api/admin/handovers')).status).toBe(403);
  });

  it('is told once: a retry hands over nothing and publishes no second handover', async () => {
    const before = (await t.outbox('app.tunako.tasks.handover.completed')).length;
    await t.publish('app.tunako.people.employee.left', EMP('e-thomas'), left());
    await t.drained();
    expect((await t.outbox('app.tunako.tasks.handover.completed')).length).toBe(before);
  });

  it('waits for the date of a scheduled departure', async () => {
    const x = await task(t, 'paul', { title: 'À rendre le 20' });
    await t.publish(
      'app.tunako.people.employee.left',
      EMP('e-paulx'),
      left({
        employeeUrn: EMP('e-paulx'),
        userId: 'paul',
        endDate: '2026-12-20',
        endsAt: '2026-12-20T22:59:59Z',
        immediate: false,
      }),
    );
    await t.drained();
    expect((await t.get('paul', `/api/tasks/${x.id}`)).body.assigneeId).toBe('paul');
    // People is told when the handover is made, not before
    expect(
      (await t.outbox('app.tunako.tasks.lifecycle.reported')).filter((e) => e.subject === EMP('e-paulx')),
    ).toHaveLength(0);
    t.clock.freeze('2026-12-21T08:00:00Z');
    await t.jobs.run();
    t.clock.freeze('2026-12-12T10:00:00Z');
    expect((await t.get('karim', `/api/tasks/${x.id}`)).body.assigneeId).toBe('karim');
    expect(
      (await t.outbox('app.tunako.tasks.lifecycle.reported')).filter((e) => e.subject === EMP('e-paulx')),
    ).toHaveLength(1);
  });

  it('fails, and says why, when nobody takes over or the admin turned it off', async () => {
    const x = await task(t, 'ines', { title: 'Orpheline' });
    await t.publish(
      'app.tunako.people.employee.left',
      EMP('e-ines'),
      left({ employeeUrn: EMP('e-ines'), userId: 'ines', successors: {} }),
    );
    await t.drained();
    expect((await t.get('ines', `/api/tasks/${x.id}`)).body.assigneeId).toBe('ines');
    const report = (await t.outbox('app.tunako.tasks.lifecycle.reported'))
      .filter((e) => e.data.phase === 'departure')
      .at(-1);
    expect(report?.data).toMatchObject({ status: 'failed' });
    expect(report?.data.reason).toMatch(/successor/);

    const settings = (await t.get('root', '/api/admin/settings')).body;
    await t.put('root', '/api/admin/settings', { ...settings, handoverOnDeparture: false });
    await t.publish(
      'app.tunako.people.employee.left',
      EMP('e-ines2'),
      left({ employeeUrn: EMP('e-ines2'), userId: 'ines' }),
    );
    await t.drained();
    expect((await t.get('ines', `/api/tasks/${x.id}`)).body.assigneeId).toBe('ines');
    expect((await t.outbox('app.tunako.tasks.lifecycle.reported')).at(-1)?.data.reason).toMatch(/off/);
    await t.put('root', '/api/admin/settings', { ...settings, handoverOnDeparture: true });
    // by hand, as an admin
    const hand = await t.post('root', '/api/admin/handovers', { fromUserId: 'ines', toUserId: 'karim' });
    expect(hand.status).toBe(201);
    expect(hand.body).toMatchObject({ reason: 'admin', count: 1 });
    expect((await t.get('karim', `/api/tasks/${x.id}`)).body.assigneeId).toBe('karim');
    expect((await t.outbox('app.tunako.tasks.task.assigned')).at(-1)?.data.reason).toBe('admin');
    expect(
      (await t.post('root', '/api/admin/handovers', { fromUserId: 'ines', toUserId: 'ines' })).status,
    ).toBe(400);
    expect(
      (await t.post('sofia', '/api/admin/handovers', { fromUserId: 'karim', toUserId: 'ines' })).status,
    ).toBe(403);
  });
});

describe('a disabled account (id.user.disabled)', () => {
  it('takes the tasks off the queue and lists them to the project owner, who reassigns them', async () => {
    const p = await project(t, 'sofia', {
      name: 'Atelier Lyon',
      members: [{ subjectType: 'user', subjectId: 'paul', role: 'editor' }],
    });
    const x = await task(t, 'sofia', {
      title: 'Réviser la scie',
      projectId: p.id,
      assigneeId: 'paul',
      dueOn: '2026-12-11',
    });
    expect((await t.get('paul', '/api/my/tasks')).body.overdue.map((i: any) => i.title)).toContain(
      'Réviser la scie',
    );

    await t.publish('app.tunako.id.user.disabled', 'urn:tunako:acme:id:user:paul', {
      userUrn: 'urn:tunako:acme:id:user:paul',
      userId: 'paul',
      reason: 'suspended',
      refs: [],
    });
    await t.drained();
    const seen = (await t.get('sofia', `/api/tasks/${x.id}`)).body;
    expect(seen).toMatchObject({ assigneeId: 'paul', assigneeDisabled: true });
    // (the person cannot call any more: ID revoked their tokens) their queue is empty for the others' counts
    // the owner's To do lists them, and the project filter finds them
    const todo = (await t.get('sofia', '/api/todo')).body;
    expect(todo.items.find((i: any) => i.urn === p.urn)).toMatchObject({
      title: '1 tâche de paul à réaffecter dans Atelier Lyon',
      actions: [],
    });
    expect(
      (await t.get('sofia', `/api/tasks?projectId=${p.id}&assigneeDisabled=true`)).body.items.map(
        (i: any) => i.id,
      ),
    ).toEqual([x.id]);
    const pending = (await t.get('root', '/api/admin/handovers')).body.pendingDisabled;
    expect(pending).toEqual([
      expect.objectContaining({ userId: 'paul', openTasks: 1, projectOwnerIds: ['sofia'] }),
    ]);
    // the owner reassigns
    const moved = await t.patch('sofia', `/api/tasks/${x.id}`, { assigneeId: 'karim' });
    expect(moved.body).toMatchObject({ assigneeId: 'karim', assigneeDisabled: false });
    expect((await t.get('sofia', '/api/todo')).body.items.find((i: any) => i.urn === p.urn)).toBeUndefined();
  });

  it('can be switched off, and the account coming back restores the queue', async () => {
    const x = await task(t, 'sofia', { title: 'Pour hana', assigneeId: 'hana', dueOn: '2026-12-10' });
    await t.publish('app.tunako.id.user.disabled', 'urn:tunako:acme:id:user:hana', {
      userUrn: 'urn:tunako:acme:id:user:hana',
      userId: 'hana',
      reason: 'suspended',
      refs: [],
    });
    await t.drained();
    expect((await t.get('sofia', `/api/tasks/${x.id}`)).body.assigneeDisabled).toBe(true);
    await t.publish('app.tunako.id.user.enabled', 'urn:tunako:acme:id:user:hana', {
      userUrn: 'urn:tunako:acme:id:user:hana',
      userId: 'hana',
      refs: [],
    });
    await t.drained();
    expect((await t.get('sofia', `/api/tasks/${x.id}`)).body.assigneeDisabled).toBe(false);
  });

  it('leaves a departed account to the leaver checklist', async () => {
    const x = await task(t, 'sofia', { title: 'Pour paul2', assigneeId: 'paul2' });
    await t.publish('app.tunako.id.user.disabled', 'urn:tunako:acme:id:user:paul2', {
      userUrn: 'urn:tunako:acme:id:user:paul2',
      userId: 'paul2',
      reason: 'departed',
      refs: [],
    });
    await t.drained();
    expect((await t.get('sofia', `/api/tasks/${x.id}`)).body.assigneeDisabled).toBe(false);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { project, startTasks, type TestTasks, task } from './helpers';

let t: TestTasks;
beforeAll(async () => {
  t = await startTasks();
  await t.seedOrg(['alice', 'bob', 'carol', 'dave']);
});
afterAll(() => t.stop());

describe('a task', () => {
  it('is private to its creator when it has no project, and assigned to them', async () => {
    const made = await task(t, 'alice', { title: 'Ranger le dossier des devis' });
    expect(made).toMatchObject({
      title: 'Ranger le dossier des devis',
      status: 'todo',
      statusLabel: 'À faire',
      priority: 'normal',
      projectId: null,
      assigneeId: 'alice',
      createdBy: 'alice',
      source: null,
    });
    expect((await t.get('bob', `/api/tasks/${made.id}`)).status).toBe(403);
    expect((await t.get('alice', `/api/tasks/${made.id}`)).status).toBe(200);
    const events = await t.outbox('app.tunako.tasks.task.created');
    expect(events.at(-1)?.data).toMatchObject({ taskUrn: made.urn, createdBy: 'alice', projectUrn: null });
  });

  it('asks a title, and refuses a bad body', async () => {
    expect((await t.post('alice', '/api/tasks', {})).status).toBe(400);
    expect((await t.post('alice', '/api/tasks', { title: 'x', dueOn: '12/12/2026' })).status).toBe(400);
    expect((await t.post('alice', '/api/tasks', { title: 'x', dueTime: '17:00' })).status).toBe(400);
    expect((await t.post('alice', '/api/tasks', { title: 'x', priority: 'asap' })).status).toBe(400);
    expect((await t.post(null, '/api/tasks', { title: 'x' })).status).toBe(401);
  });

  it('notifies somebody else it is assigned to, not the creator', async () => {
    const before = (await t.outbox('app.tunako.tasks.task.assigned')).length;
    await task(t, 'alice', { title: 'Pour moi' });
    expect((await t.outbox('app.tunako.tasks.task.assigned')).length).toBe(before);
    const made = await task(t, 'alice', { title: 'Pour Bob', assigneeId: 'bob', dueOn: '2026-12-14' });
    const assigned = (await t.outbox('app.tunako.tasks.task.assigned')).at(-1);
    expect(assigned?.data).toMatchObject({
      taskUrn: made.urn,
      assigneeId: 'bob',
      previousAssigneeId: null,
      assignedBy: 'alice',
      reason: 'creation',
      dueOn: '2026-12-14',
    });
    // Bob is on it: he sees it though he has no project.
    expect((await t.get('bob', `/api/tasks/${made.id}`)).status).toBe(200);
    expect(await t.fga.check('user:bob', 'viewer', `task:${made.id}`)).toBe(true);
  });

  it('is completed, with the events and the activity, and reopened', async () => {
    const made = await task(t, 'alice', { title: 'À finir', dueOn: '2026-12-12' });
    const done = await t.post('alice', `/api/tasks/${made.id}/complete`);
    expect(done.body).toMatchObject({ status: 'done', completedBy: 'alice' });
    expect(done.body.completedAt).toBeTruthy();
    const completed = (await t.outbox('app.tunako.tasks.task.completed')).at(-1);
    expect(completed?.data).toMatchObject({ taskUrn: made.urn, completedBy: 'alice', dueOn: '2026-12-12' });
    const updated = (await t.outbox('app.tunako.tasks.task.updated')).at(-1);
    expect(updated?.data).toMatchObject({ taskUrn: made.urn, status: 'done', changed: ['status'] });
    // idempotent: no second event
    const n = (await t.outbox('app.tunako.tasks.task.completed')).length;
    await t.post('alice', `/api/tasks/${made.id}/complete`);
    expect((await t.outbox('app.tunako.tasks.task.completed')).length).toBe(n);

    const back = await t.post('alice', `/api/tasks/${made.id}/reopen`);
    expect(back.body).toMatchObject({ status: 'todo', completedAt: null });
    expect((await t.outbox('app.tunako.tasks.task.updated')).at(-1)?.data).toMatchObject({ status: 'todo' });
    const activity = await t.get('alice', `/api/tasks/${made.id}/activity`);
    expect(activity.body.items.map((a: any) => a.action)).toEqual(['reopened', 'completed', 'created']);
  });

  it('follows the right events when a field changes', async () => {
    const made = await task(t, 'alice', { title: 'Avant', dueOn: '2026-12-14' });
    const patched = await t.patch('alice', `/api/tasks/${made.id}`, {
      title: 'Après',
      priority: 'high',
      dueOn: '2026-12-16',
      dueTime: '10:00',
    });
    expect(patched.body).toMatchObject({
      title: 'Après',
      priority: 'high',
      dueOn: '2026-12-16',
      dueTime: '10:00',
    });
    const due = (await t.outbox('app.tunako.tasks.task.due.changed')).at(-1);
    expect(due?.data).toMatchObject({
      taskUrn: made.urn,
      previousDueOn: '2026-12-14',
      dueOn: '2026-12-16',
      dueTime: '10:00',
      changedBy: 'alice',
    });
    const updated = (await t.outbox('app.tunako.tasks.task.updated')).at(-1);
    expect(updated?.data).toMatchObject({ taskUrn: made.urn, changed: ['title', 'priority'] });

    const reassigned = await t.patch('alice', `/api/tasks/${made.id}`, { assigneeId: 'erin' });
    expect(reassigned.body.assigneeId).toBe('erin');
    expect((await t.outbox('app.tunako.tasks.task.assigned')).at(-1)?.data).toMatchObject({
      assigneeId: 'erin',
      previousAssigneeId: 'alice',
      reason: 'manual',
    });
    // clearing a date is a change too
    await t.patch('alice', `/api/tasks/${made.id}`, { dueOn: null });
    expect((await t.outbox('app.tunako.tasks.task.due.changed')).at(-1)?.data).toMatchObject({
      previousDueOn: '2026-12-16',
      dueOn: null,
      dueTime: null,
    });
  });

  it('completes through a status patch the same way', async () => {
    const made = await task(t, 'alice', { title: 'Par patch' });
    const before = (await t.outbox('app.tunako.tasks.task.completed')).length;
    const done = await t.patch('alice', `/api/tasks/${made.id}`, { status: 'done' });
    expect(done.body.status).toBe('done');
    expect((await t.outbox('app.tunako.tasks.task.completed')).length).toBe(before + 1);
    const blocked = await t.patch('alice', `/api/tasks/${made.id}`, { status: 'blocked' });
    expect(blocked.body).toMatchObject({ status: 'blocked', completedAt: null });
  });

  it('is deleted with its sub-tasks, and announced', async () => {
    const parent = await task(t, 'alice', { title: 'Parent' });
    const child = await task(t, 'alice', { title: 'Enfant', parentId: parent.id });
    expect((await t.del('alice', `/api/tasks/${parent.id}`)).status).toBe(204);
    expect((await t.get('alice', `/api/tasks/${child.id}`)).status).toBe(403);
    const gone = (await t.outbox('app.tunako.tasks.task.deleted')).map((e) => e.subject);
    expect(gone).toEqual(expect.arrayContaining([parent.urn, child.urn]));
    expect(await t.fga.check('user:alice', 'viewer', `task:${parent.id}`)).toBe(false);
  });
});

describe('sub-tasks, checklist and watchers', () => {
  it('goes two levels deep and no further', async () => {
    const p = await task(t, 'alice', { title: 'Niveau 0' });
    const c = await task(t, 'alice', { title: 'Niveau 1', parentId: p.id });
    const g = await t.post('alice', '/api/tasks', { title: 'Niveau 2', parentId: c.id });
    expect(g.status).toBe(201);
    expect((await t.post('alice', '/api/tasks', { title: 'Niveau 3', parentId: g.body.id })).status).toBe(
      400,
    );
    const detail = (await t.get('alice', `/api/tasks/${p.id}`)).body;
    expect(detail.subtasks).toEqual({ total: 1, done: 0 });
    expect(detail.subtaskList.map((x: any) => x.title)).toEqual(['Niveau 1', 'Niveau 2']);
    const top = await t.get('alice', '/api/tasks?topLevel=true&limit=200');
    expect(top.body.items.every((x: any) => x.parentId === null)).toBe(true);
  });

  it('keeps a checklist of boxes', async () => {
    const made = await task(t, 'alice', { title: 'Avec cases', checklist: ['Une', 'Deux'] });
    const box = await t.post('alice', `/api/tasks/${made.id}/checklist`, { text: 'Trois' });
    expect(box.status).toBe(201);
    const ticked = await t.patch('alice', `/api/checklist-items/${box.body.id}`, { done: true });
    expect(ticked.body).toMatchObject({ text: 'Trois', done: true });
    const detail = (await t.get('alice', `/api/tasks/${made.id}`)).body;
    expect(detail.checklist).toEqual({ total: 3, done: 1 });
    expect(detail.checklistItems.map((i: any) => i.text)).toEqual(['Une', 'Deux', 'Trois']);
    expect((await t.patch('bob', `/api/checklist-items/${box.body.id}`, { done: false })).status).toBe(403);
    expect((await t.del('alice', `/api/checklist-items/${box.body.id}`)).status).toBe(204);
  });

  it('lets a person watch a task they may see, and tells the model', async () => {
    const made = await task(t, 'alice', { title: 'Observée', assigneeId: 'bob' });
    // dave sees nothing yet
    expect((await t.put('dave', `/api/tasks/${made.id}/watchers/dave`, {})).status).toBe(403);
    // an editor (the creator) adds him
    expect((await t.put('alice', `/api/tasks/${made.id}/watchers/dave`, {})).status).toBe(204);
    expect((await t.get('dave', `/api/tasks/${made.id}`)).body.watcherIds).toEqual(['dave']);
    expect(await t.fga.check('user:dave', 'viewer', `task:${made.id}`)).toBe(true);
    // a person removes themselves
    expect((await t.del('dave', `/api/tasks/${made.id}/watchers/dave`)).status).toBe(204);
    expect((await t.get('dave', `/api/tasks/${made.id}`)).status).toBe(403);
  });
});

describe('"Mes tâches"', () => {
  it('groups by when, with the source filter and its counts', async () => {
    await task(t, 'carol', { title: 'En retard', dueOn: '2026-12-09' });
    await task(t, 'carol', { title: "Aujourd'hui", dueOn: '2026-12-12' });
    await task(t, 'carol', { title: 'À venir', dueOn: '2026-12-14' });
    await task(t, 'carol', { title: 'Sans date' });
    await task(t, 'carol', {
      title: 'Relance CRM',
      dueOn: '2026-12-15',
      source: { app: 'crm', urn: 'urn:tunako:acme:crm:opportunity:o1', label: 'Opportunité Verdier' },
    });
    const finished = await task(t, 'carol', { title: 'Fait ce matin', dueOn: '2026-12-12' });
    await t.post('carol', `/api/tasks/${finished.id}/complete`);

    const mine = (await t.get('carol', '/api/my/tasks')).body;
    const titles = (g: string) => mine[g].map((x: any) => x.title);
    expect(titles('overdue')).toEqual(['En retard']);
    expect(titles('today')).toEqual(["Aujourd'hui"]);
    expect(titles('upcoming')).toEqual(['À venir', 'Relance CRM']);
    expect(titles('noDate')).toEqual(['Sans date']);
    expect(titles('doneToday')).toEqual(['Fait ce matin']);
    expect(mine.counts).toMatchObject({ open: 5, overdue: 1, bySource: { manual: 4, crm: 1 } });
    expect(mine.overdue[0].overdue).toBe(true);

    const onlyCrm = (await t.get('carol', '/api/my/tasks?source=crm')).body;
    expect(onlyCrm.upcoming.map((x: any) => x.title)).toEqual(['Relance CRM']);
    expect(onlyCrm.upcoming[0].source).toEqual({
      app: 'crm',
      urn: 'urn:tunako:acme:crm:opportunity:o1',
      label: 'Opportunité Verdier',
    });
    expect(onlyCrm.today).toEqual([]);
    // the chips keep their numbers whatever the filter
    expect(onlyCrm.counts.bySource).toEqual({ manual: 4, crm: 1 });
    const manual = (await t.get('carol', '/api/my/tasks?source=manual')).body;
    expect(manual.upcoming.map((x: any) => x.title)).toEqual(['À venir']);
    const both = (await t.get('carol', '/api/my/tasks?source=manual&source=crm')).body;
    expect(both.upcoming).toHaveLength(2);
  });
});

describe('source and externalKey', () => {
  it('returns the first task for a second create with the same key', async () => {
    const body = {
      title: 'Relancer la facture FA-2026-1187',
      source: {
        app: 'invoicerr',
        urn: 'urn:tunako:acme:invoicerr:invoice:fa1187',
        label: 'Facture FA-2026-1187',
      },
      externalKey: 'unpaid-1',
    };
    const first = await t.post('alice', '/api/tasks', body);
    const second = await t.post('alice', '/api/tasks', body);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    const list = await t.get('alice', `/api/tasks?sourceUrn=${body.source.urn}`);
    expect(list.body.items).toHaveLength(1);
    expect(first.body).toMatchObject({ sourceUrn: body.source.urn, source: { app: 'invoicerr' } });
    const created = (await t.outbox('app.tunako.tasks.task.created')).filter(
      (e) => e.data.sourceUrn === body.source.urn,
    );
    expect(created).toHaveLength(1);
    expect(created[0].data.refs).toEqual([{ urn: body.source.urn, rel: 'source' }]);
  });

  it('accepts the first version body with sourceUrn', async () => {
    const urn = 'urn:tunako:acme:chat:message:m1';
    const made = await t.post('alice', '/api/tasks', { title: 'Depuis un message', sourceUrn: urn });
    expect(made.body).toMatchObject({ sourceUrn: urn, source: { app: 'chat', urn } });
    const linked = await t.get('alice', `/api/tasks?linkedUrn=${urn}`);
    expect(linked.body.items.map((x: any) => x.id)).toContain(made.body.id);
  });

  it('creates up to 100 tasks at once, all or nothing', async () => {
    const ok = await t.post('alice', '/api/tasks/batch', {
      tasks: [
        {
          title: 'Un',
          assigneeId: 'bob',
          externalKey: 'k1',
          source: { app: 'people', urn: 'urn:tunako:acme:people:employee:e9' },
        },
        { title: 'Deux', dueOn: '2026-12-20' },
      ],
    });
    expect(ok.status).toBe(201);
    expect(ok.body.map((x: any) => x.title)).toEqual(['Un', 'Deux']);
    const again = await t.post('alice', '/api/tasks/batch', {
      tasks: [
        {
          title: 'Un',
          assigneeId: 'bob',
          externalKey: 'k1',
          source: { app: 'people', urn: 'urn:tunako:acme:people:employee:e9' },
        },
      ],
    });
    expect(again.body[0].id).toBe(ok.body[0].id);
    const bad = await t.post('alice', '/api/tasks/batch', { tasks: [{ title: 'Bon' }, { title: '' }] });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('tasks[1]');
    expect((await t.get('alice', '/api/tasks?q=Bon')).body.items).toHaveLength(0);
  });
});

describe('recurrence', () => {
  it('creates the next occurrence when the task is completed', async () => {
    const made = await task(t, 'alice', {
      title: 'Point hebdo',
      dueOn: '2026-12-14',
      dueTime: '09:00',
      recurrence: { freq: 'weekly' },
      checklist: ['Préparer'],
      links: ['urn:tunako:acme:notes:page:p1'],
    });
    await t.patch(
      'alice',
      `/api/checklist-items/${(await t.get('alice', `/api/tasks/${made.id}`)).body.checklistItems[0].id}`,
      {
        done: true,
      },
    );
    const done = await t.post('alice', `/api/tasks/${made.id}/complete`);
    expect(done.body.nextOccurrenceUrn).toMatch(/^urn:tunako:acme:tasks:task:/);
    const next = (await t.get('alice', `/api/tasks/${done.body.nextOccurrenceUrn.split(':').pop()}`)).body;
    expect(next).toMatchObject({
      title: 'Point hebdo',
      dueOn: '2026-12-21',
      dueTime: '09:00',
      status: 'todo',
    });
    expect(next.recurrence).toMatchObject({ freq: 'weekly' });
    expect(next.checklistItems).toMatchObject([{ text: 'Préparer', done: false }]);
    expect(next.links.map((l: any) => l.urn)).toEqual(['urn:tunako:acme:notes:page:p1']);
    const completed = (await t.outbox('app.tunako.tasks.task.completed')).at(-1);
    expect(completed?.data.nextOccurrenceUrn).toBe(done.body.nextOccurrenceUrn);
    const created = (await t.outbox('app.tunako.tasks.task.created')).at(-1);
    expect(created?.data.recurrenceOf).toBe(made.urn);
    // reopening keeps the occurrence that exists
    await t.post('alice', `/api/tasks/${made.id}/reopen`);
    expect((await t.get('alice', `/api/tasks/${made.id}`)).body.nextOccurrenceUrn).toBe(
      done.body.nextOccurrenceUrn,
    );
  });

  it('stops at its end date and counts from today when there was no due date', async () => {
    const ended = await task(t, 'alice', {
      title: 'Finira',
      dueOn: '2026-12-14',
      recurrence: { freq: 'daily', until: '2026-12-14' },
    });
    expect((await t.post('alice', `/api/tasks/${ended.id}/complete`)).body.nextOccurrenceUrn).toBeNull();
    const undated = await task(t, 'alice', { title: 'Sans date', recurrence: { freq: 'monthly' } });
    const done = await t.post('alice', `/api/tasks/${undated.id}/complete`);
    const next = (await t.get('alice', `/api/tasks/${done.body.nextOccurrenceUrn.split(':').pop()}`)).body;
    expect(next.dueOn).toBe('2027-01-12');
  });

  it('refuses a bad rule', async () => {
    expect((await t.post('alice', '/api/tasks', { title: 'x', recurrence: { freq: 'hourly' } })).status).toBe(
      400,
    );
    expect(
      (await t.post('alice', '/api/tasks', { title: 'x', recurrence: { freq: 'daily', interval: 0 } }))
        .status,
    ).toBe(400);
  });
});

describe('search, listing and rights', () => {
  it('finds by title and description, only what the caller may see', async () => {
    const p = await project(t, 'alice', { name: 'Recherche' });
    await task(t, 'alice', { title: 'Commander le chêne massif', projectId: p.id });
    await task(t, 'alice', { title: 'Autre', description: 'chêne aussi' });
    await task(t, 'bob', { title: 'Le chêne de Bob' });
    const hits = (await t.get('alice', '/api/search?q=chêne')).body;
    expect(hits.map((h: any) => h.title).sort()).toEqual(['Autre', 'Commander le chêne massif']);
    expect(hits.find((h: any) => h.title.startsWith('Commander'))).toMatchObject({
      type: 'task',
      projectName: 'Recherche',
    });
    const projects = (await t.get('alice', '/api/search?q=Recherche')).body;
    expect(projects.find((h: any) => h.type === 'project')).toMatchObject({ title: 'Recherche' });
    expect((await t.get('alice', '/api/search')).status).toBe(400);
  });

  it('filters, sorts and pages', async () => {
    const p = await project(t, 'alice', { name: 'Filtres' });
    for (const [title, due, priority] of [
      ['a', '2026-12-20', 'low'],
      ['b', '2026-12-10', 'urgent'],
      ['c', null, 'high'],
    ] as const)
      await task(t, 'alice', { title, dueOn: due, priority, projectId: p.id });
    const byDue = (await t.get('alice', `/api/tasks?projectId=${p.id}&sort=due`)).body.items.map(
      (x: any) => x.title,
    );
    expect(byDue).toEqual(['b', 'a', 'c']);
    const byPriority = (await t.get('alice', `/api/tasks?projectId=${p.id}&sort=priority`)).body.items.map(
      (x: any) => x.title,
    );
    expect(byPriority).toEqual(['b', 'c', 'a']);
    expect(
      (await t.get('alice', `/api/tasks?projectId=${p.id}&overdue=true`)).body.items.map((x: any) => x.title),
    ).toEqual(['b']);
    expect((await t.get('alice', `/api/tasks?projectId=${p.id}&priority=high`)).body.items).toHaveLength(1);
    expect(
      (await t.get('alice', `/api/tasks?projectId=${p.id}&dueFrom=2026-12-15&dueTo=2026-12-31`)).body.items,
    ).toHaveLength(1);
    const page = (await t.get('alice', `/api/tasks?projectId=${p.id}&limit=2`)).body;
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).toBe('2');
    const rest = (await t.get('alice', `/api/tasks?projectId=${p.id}&limit=2&cursor=${page.nextCursor}`))
      .body;
    expect(rest.items).toHaveLength(1);
    expect(rest.nextCursor).toBeNull();
    expect((await t.get('alice', '/api/tasks?status=waiting')).status).toBe(400);
    // bob has no right on the project: nothing leaks
    expect((await t.get('bob', `/api/tasks?projectId=${p.id}`)).body.items).toEqual([]);
  });
});

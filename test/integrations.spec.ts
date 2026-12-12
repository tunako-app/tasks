import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type FakeApp, fakeApp, project, startTasks, type TestTasks, task } from './helpers';

let t: TestTasks;
let chat: FakeApp;
let drive: FakeApp;
let id: FakeApp;
let crm: FakeApp;

beforeAll(async () => {
  chat = await fakeApp();
  drive = await fakeApp();
  id = await fakeApp();
  crm = await fakeApp();
  t = await startTasks({ peers: { chat: chat.url, drive: drive.url, id: id.url, crm: crm.url } });
  await t.seedOrg(['alice', 'bob', 'carol', 'dave', 'root'], { admin: ['root'] });
});
afterAll(async () => {
  await t.stop();
  for (const f of [chat, drive, id, crm]) await f.close();
});

describe('comments with Chat enabled', () => {
  it("are the messages of a Chat thread about the task, with the caller's token", async () => {
    const made = await task(t, 'alice', { title: 'À discuter' });
    chat.on('GET /api/threads', () => ({
      body: {
        about: made.urn,
        threadUrn: 'urn:tunako:acme:chat:thread:th1',
        messages: [
          {
            urn: 'urn:tunako:acme:chat:message:m1',
            authorId: 'bob',
            text: 'Salut <@alice>',
            createdAt: '2026-12-11T09:15:00Z',
          },
        ],
      },
    }));
    chat.on('POST /api/threads', (c) => ({
      status: 201,
      body: {
        urn: 'urn:tunako:acme:chat:message:m2',
        authorId: 'alice',
        text: c.body.text,
        createdAt: '2026-12-12T10:00:00Z',
      },
    }));
    const list = await t.get('alice', `/api/tasks/${made.id}/comments`);
    expect(list.body).toMatchObject({
      backend: 'chat',
      threadUrn: 'urn:tunako:acme:chat:thread:th1',
      items: [
        { id: 'm1', authorId: 'bob', text: 'Salut <@alice>', messageUrn: 'urn:tunako:acme:chat:message:m1' },
      ],
    });
    const added = await t.post('alice', `/api/tasks/${made.id}/comments`, { text: 'Validé côté chiffrage' });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      messageUrn: 'urn:tunako:acme:chat:message:m2',
      text: 'Validé côté chiffrage',
    });
    const post = chat.calls.filter((c) => c.method === 'POST' && c.path === '/api/threads').at(-1);
    expect(post?.query.about).toBe(made.urn);
    expect(post?.auth).toMatch(/^Bearer ey/);
    // the thread is remembered as a pointer, and the detail says which backend answers
    const detail = (await t.get('alice', `/api/tasks/${made.id}`)).body;
    expect(detail.comments).toEqual({ backend: 'chat', threadUrn: 'urn:tunako:acme:chat:thread:th1' });
    // Chat's rights are Chat's: a refusal is a refusal
    chat.on('GET /api/threads', () => ({ status: 403 }));
    expect((await t.get('alice', `/api/tasks/${made.id}/comments`)).status).toBe(403);
    // and a person who may not view the task never reaches Chat
    const before = chat.calls.length;
    expect((await t.get('bob', `/api/tasks/${made.id}/comments`)).status).toBe(403);
    expect(chat.calls.length).toBe(before);
  });

  it("edit and delete go to Chat's message", async () => {
    const made = await task(t, 'alice', { title: 'Édition' });
    chat.on('PATCH /api/messages/m9', (c) => ({
      body: {
        urn: 'urn:tunako:acme:chat:message:m9',
        authorId: 'alice',
        text: c.body.text,
        createdAt: '2026-12-12T10:00:00Z',
      },
    }));
    chat.on('DELETE /api/messages/m9', () => ({ status: 204 }));
    expect((await t.patch('alice', `/api/tasks/${made.id}/comments/m9`, { text: 'Corrigé' })).body.text).toBe(
      'Corrigé',
    );
    expect((await t.del('alice', `/api/tasks/${made.id}/comments/m9`)).status).toBe(204);
  });

  it('never write to the internal thread when Chat is on but away', async () => {
    const made = await task(t, 'alice', { title: 'Chat absent' });
    chat.on('POST /api/threads', () => ({ status: 503 }));
    expect((await t.post('alice', `/api/tasks/${made.id}/comments`, { text: 'Perdu ?' })).status).toBe(503);
    expect((await t.db.query('SELECT count(*) AS n FROM comments')).rows[0].n).toBe('0');
  });
});

describe('comments without Chat', () => {
  let n: TestTasks;
  beforeAll(async () => {
    n = await startTasks({ apps: ['id', 'home', 'tasks'] });
    await n.seedOrg(['alice', 'bob', 'carol']);
  });
  afterAll(() => n.stop());

  it('are a flat internal thread, with the same endpoints', async () => {
    const p = await project(n, 'alice', {
      name: 'Interne',
      members: [
        { subjectType: 'user', subjectId: 'bob', role: 'reader' },
        { subjectType: 'user', subjectId: 'carol', role: 'editor' },
      ],
    });
    const made = await task(n, 'alice', { title: 'Sans Chat', projectId: p.id });
    expect((await n.get('alice', `/api/tasks/${made.id}`)).body.comments).toEqual({
      backend: 'internal',
      threadUrn: null,
    });
    const first = await n.post('alice', `/api/tasks/${made.id}/comments`, { text: 'Premier' });
    expect(first.status).toBe(201);
    // a reader of the project comments
    const second = await n.post('bob', `/api/tasks/${made.id}/comments`, { text: 'Deuxième <@alice>' });
    expect(second.status).toBe(201);
    const list = (await n.get('carol', `/api/tasks/${made.id}/comments`)).body;
    expect(list).toMatchObject({ backend: 'internal', threadUrn: null, nextCursor: null });
    expect(list.items.map((c: any) => [c.authorId, c.text])).toEqual([
      ['alice', 'Premier'],
      ['bob', 'Deuxième <@alice>'],
    ]);
    expect((await n.get('alice', `/api/tasks/${made.id}`)).body.commentCount).toBe(2);
    // one's own comment only
    expect(
      (await n.patch('alice', `/api/tasks/${made.id}/comments/${second.body.id}`, { text: 'Volé' })).status,
    ).toBe(403);
    const edited = await n.patch('bob', `/api/tasks/${made.id}/comments/${second.body.id}`, {
      text: 'Corrigé',
    });
    expect(edited.body).toMatchObject({ text: 'Corrigé' });
    expect((await n.get('alice', `/api/tasks/${made.id}/comments`)).body.items[1].editedAt).toBeTruthy();
    // delete: the author, or an owner of the project, not an editor
    expect((await n.del('carol', `/api/tasks/${made.id}/comments/${second.body.id}`)).status).toBe(403);
    expect((await n.del('alice', `/api/tasks/${made.id}/comments/${second.body.id}`)).status).toBe(204);
    expect((await n.post('root', `/api/tasks/${made.id}/comments`, { text: 'Intrus' })).status).toBe(403);
    expect((await n.post('alice', `/api/tasks/${made.id}/comments`, { text: '' })).status).toBe(400);
    // the search reads internal comments
    expect((await n.get('alice', '/api/search?q=Premier')).body.map((h: any) => h.title)).toEqual([
      'Sans Chat',
    ]);
    expect((await n.get('carol', '/api/search?q=Premier')).body.map((h: any) => h.title)).toEqual([
      'Sans Chat',
    ]);
    expect((await n.get('root', '/api/search?q=Premier')).body).toEqual([]);
  });

  it('refuse to attach a file, and offer no channel or folder', async () => {
    const made = await task(n, 'alice', { title: 'Sans Drive' });
    expect(
      (
        await n.post('alice', `/api/tasks/${made.id}/attachments`, {
          fileUrn: 'urn:tunako:acme:drive:file:f1',
        })
      ).status,
    ).toBe(409);
    expect((await n.get('alice', '/api/config')).body).toMatchObject({
      offerChatChannel: false,
      offerDriveFolder: false,
    });
  });
});

describe('attachments and links', () => {
  it('keep the Drive file where it is and share it with the project when the caller owns it', async () => {
    const p = await project(t, 'alice', {
      name: 'Pièces',
      members: [{ subjectType: 'user', subjectId: 'bob', role: 'reader' }],
    });
    const made = await task(t, 'alice', { title: 'Avec pièce', projectId: p.id });
    await t.grant([
      { user: 'user:alice', relation: 'owner', object: 'file:devis' },
      { user: 'user:alice', relation: 'reader', object: 'file:plan' },
      { user: 'user:dave', relation: 'owner', object: 'file:prive' },
    ]);
    expect((await t.get('bob', `/api/tasks/${made.id}`)).body.attachmentCount).toBe(0);
    expect(await t.fga.check('user:bob', 'viewer', 'file:devis')).toBe(false);
    const attached = await t.post('alice', `/api/tasks/${made.id}/attachments`, {
      fileUrn: 'urn:tunako:acme:drive:file:devis',
    });
    expect(attached.status).toBe(201);
    expect(attached.body).toMatchObject({
      fileUrn: 'urn:tunako:acme:drive:file:devis',
      addedBy: 'alice',
      shareWarning: null,
    });
    // everybody who sees the task may now open the file
    expect(await t.fga.check('user:bob', 'viewer', 'file:devis')).toBe(true);
    // a file one only reads: attached, with a warning, nothing shared
    const plan = await t.post('alice', `/api/tasks/${made.id}/attachments`, {
      fileUrn: 'urn:tunako:acme:drive:file:plan',
    });
    expect(plan.body.shareWarning).toMatch(/partagé/);
    expect(await t.fga.check('user:bob', 'viewer', 'file:plan')).toBe(false);
    // a file one may not view
    expect(
      (
        await t.post('alice', `/api/tasks/${made.id}/attachments`, {
          fileUrn: 'urn:tunako:acme:drive:file:prive',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await t.post('alice', `/api/tasks/${made.id}/attachments`, {
          fileUrn: 'urn:tunako:acme:notes:page:p1',
        })
      ).status,
    ).toBe(400);
    const detail = (await t.get('bob', `/api/tasks/${made.id}`)).body;
    expect(detail.attachments.map((a: any) => a.fileUrn)).toEqual([
      'urn:tunako:acme:drive:file:devis',
      'urn:tunako:acme:drive:file:plan',
    ]);
    expect((await t.del('alice', `/api/tasks/${made.id}/attachments/${attached.body.id}`)).status).toBe(204);
    // the file and its sharing stay
    expect(await t.fga.check('user:bob', 'viewer', 'file:devis')).toBe(true);
    expect((await t.del('alice', `/api/tasks/${made.id}/attachments/${attached.body.id}`)).status).toBe(404);
  });

  it('link objects of other apps, after asking their app whether the caller may see them', async () => {
    const made = await task(t, 'alice', { title: 'Reliée' });
    crm.on('GET /api/refs/describe', (c) =>
      c.query.urn.endsWith(':secret')
        ? { status: 403, body: { restricted: true } }
        : { body: { urn: c.query.urn, title: 'Opportunité' } },
    );
    const link = await t.post('alice', `/api/tasks/${made.id}/links`, {
      urn: 'urn:tunako:acme:crm:opportunity:o1',
      rel: 'source',
    });
    expect(link.status).toBe(201);
    expect(link.body).toMatchObject({ urn: 'urn:tunako:acme:crm:opportunity:o1', rel: 'source' });
    expect(crm.calls.at(-1)?.auth).toMatch(/^Bearer /);
    expect(
      (await t.post('alice', `/api/tasks/${made.id}/links`, { urn: 'urn:tunako:acme:crm:opportunity:o1' }))
        .status,
    ).toBe(409);
    expect(
      (
        await t.post('alice', `/api/tasks/${made.id}/links`, {
          urn: 'urn:tunako:acme:crm:opportunity:secret',
        })
      ).status,
    ).toBe(403);
    expect(
      (await t.get('alice', `/api/tasks?linkedUrn=urn:tunako:acme:crm:opportunity:o1`)).body.items.map(
        (x: any) => x.id,
      ),
    ).toEqual([made.id]);
    expect((await t.del('alice', `/api/tasks/${made.id}/links/${link.body.id}`)).status).toBe(204);
    expect(
      (await t.get('alice', `/api/tasks?linkedUrn=urn:tunako:acme:crm:opportunity:o1`)).body.items,
    ).toEqual([]);
  });

  it('refuse a task made from an object the caller may not see: a task cannot be used to probe', async () => {
    crm.on('GET /api/refs/describe', (c) => ({
      status: c.query.urn.endsWith(':secret') ? 403 : 404,
      body: {},
    }));
    const res = await t.post('alice', '/api/tasks', {
      title: 'Sonde',
      source: { app: 'crm', urn: 'urn:tunako:acme:crm:opportunity:secret' },
    });
    expect(res.status).toBe(403);
    expect(
      (
        await t.post('alice', '/api/tasks', {
          title: 'Sonde 2',
          source: { app: 'crm', urn: 'urn:tunako:acme:crm:opportunity:nothing' },
        })
      ).status,
    ).toBe(403);
    expect((await t.get('alice', '/api/tasks?q=Sonde')).body.items).toEqual([]);
    // a task of this app is checked against its own rights
    const mine = await task(t, 'bob', { title: 'À Bob' });
    expect(
      (await t.post('alice', '/api/tasks', { title: 'Sonde 3', source: { app: 'tasks', urn: mine.urn } }))
        .status,
    ).toBe(403);
    // the owning app failing is not an answer: 502, nothing created
    crm.on('GET /api/refs/describe', () => ({ status: 500 }));
    expect(
      (
        await t.post('alice', '/api/tasks', {
          title: 'Sonde 4',
          source: { app: 'crm', urn: 'urn:tunako:acme:crm:opportunity:o2' },
        })
      ).status,
    ).toBe(502);
  });
});

describe('quick add', () => {
  it('reads the line of the mockup: title, date, person and project', async () => {
    id.on('GET /api/users', (c) => ({
      body: [
        { id: 'karim', name: 'Karim Haddad', email: 'karim@acme.example' },
        { id: 'karine', name: 'Karine Lopez', email: 'karine@acme.example' },
        { id: 'thomas', name: 'Thomas Girard', email: 'thomas@acme.example' },
      ].filter((u) => (u.name + u.email).toLowerCase().includes((c.query.q ?? '').toLowerCase())),
    }));
    await project(t, 'alice', { name: 'Chantier Verdier 2027' });
    await project(t, 'alice', { name: 'Devis 2026' });
    await project(t, 'bob', { name: 'Chez Bob' });
    const line = 'Relancer Verdier pour la pose demain @Thomas #Chantier Verdier 2027';
    const parsed = (await t.post('alice', '/api/tasks/parse', { text: line })).body;
    const proj = (await t.get('alice', '/api/projects')).body.items.find(
      (x: any) => x.name === 'Chantier Verdier 2027',
    );
    expect(parsed).toEqual({
      title: 'Relancer Verdier pour la pose',
      dueOn: '2026-12-13',
      dueTime: null,
      assigneeId: 'thomas',
      projectId: proj.id,
      priority: null,
      ambiguous: [],
    });
    // the same words, then the task: the screen confirms with createTask
    const made = await t.post('alice', '/api/tasks', {
      title: parsed.title,
      dueOn: parsed.dueOn,
      assigneeId: parsed.assigneeId,
      projectId: parsed.projectId,
    });
    expect(made.status).toBe(201);
    expect(id.calls.at(-1)?.auth).toMatch(/^Bearer /);
    // nothing was created by parsing
    expect((await t.get('alice', '/api/tasks?q=Relancer Verdier')).body.items).toHaveLength(1);
  });

  it('says when a mention names several people, and ignores a project the caller cannot edit', async () => {
    const parsed = (
      await t.post('alice', '/api/tasks/parse', { text: 'Appeler @Kar #Chez Bob lundi à 17h !haute' })
    ).body;
    expect(parsed.title).toBe('Appeler');
    expect(parsed).toMatchObject({
      dueOn: '2026-12-14',
      dueTime: '17:00',
      priority: 'high',
      projectId: null,
      assigneeId: null,
    });
    expect(parsed.ambiguous).toEqual([
      {
        token: '@Kar',
        candidates: [
          { id: 'karim', name: 'Karim Haddad' },
          { id: 'karine', name: 'Karine Lopez' },
        ],
      },
    ]);
    expect((await t.post('alice', '/api/tasks/parse', { text: '' })).status).toBe(400);
    expect((await t.post('alice', '/api/tasks/parse', { text: 'x'.repeat(501) })).status).toBe(400);
  });

  it('finds people in what the events taught it when ID does not answer', async () => {
    id.on('GET /api/users', () => ({ status: 500 }));
    await t.publish('app.tunako.id.user.created', 'urn:tunako:acme:id:user:zoe', {
      userUrn: 'urn:tunako:acme:id:user:zoe',
      userId: 'zoe',
      name: 'Zoé Martin',
      email: 'zoe@acme.example',
      kind: 'person',
      status: 'active',
      refs: [],
    });
    await t.drained();
    expect((await t.post('alice', '/api/tasks/parse', { text: 'Écrire @Zoe' })).body.assigneeId).toBe('zoe');
  });
});

describe('the card, the To do widget and the config', () => {
  it('describes a task and a project live, and keeps the restricted ones restricted', async () => {
    const p = await project(t, 'alice', { name: 'Cartes' });
    await t.patch('alice', `/api/projects/${p.id}`, { statusNames: { in_progress: 'En fabrication' } });
    const made = await task(t, 'alice', {
      title: 'Une carte',
      projectId: p.id,
      dueOn: '2026-12-14',
      assigneeId: 'alice',
    });
    await t.patch('alice', `/api/tasks/${made.id}`, { status: 'in_progress' });
    const card = await t.get('alice', `/api/refs/describe?urn=${encodeURIComponent(made.urn)}`);
    expect(card.body).toMatchObject({
      urn: made.urn,
      app: 'tasks',
      type: 'task',
      title: 'Une carte',
      state: 'in_progress',
      url: `${t.cfg.appUrls.tasks}/r/${made.urn}`,
    });
    expect(card.body.subtitle).toContain('En fabrication');
    expect(card.body.subtitle).toContain('14 décembre 2026');
    const pcard = await t.get('alice', `/api/refs/describe?urn=${encodeURIComponent(p.urn)}`);
    expect(pcard.body).toMatchObject({
      type: 'project',
      title: 'Cartes',
      subtitle: '0 sur 1 tâches terminées',
    });
    // a task of a project one may not see is restricted, whether or not it exists
    expect((await t.get('dave', `/api/refs/describe?urn=${encodeURIComponent(made.urn)}`)).status).toBe(403);
    expect(
      (
        await t.get(
          'dave',
          '/api/refs/describe?urn=urn:tunako:acme:tasks:task:00000000-0000-4000-8000-000000000000',
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await t.get(
          'alice',
          '/api/refs/describe?urn=urn:tunako:acme:tasks:task:00000000-0000-4000-8000-000000000000',
        )
      ).status,
    ).toBe(403);
    expect((await t.get('alice', '/api/refs/describe?urn=urn:tunako:acme:drive:file:f1')).status).toBe(404);
    // the task a person is only watching or assigned is theirs
    const given = await task(t, 'alice', { title: 'Pour Dave', assigneeId: 'dave' });
    expect((await t.get('dave', `/api/refs/describe?urn=${encodeURIComponent(given.urn)}`)).status).toBe(200);
  });

  it('lists what is due or overdue for the caller, with a done action', async () => {
    await task(t, 'carol', { title: 'En retard', dueOn: '2026-12-10', dueTime: '09:00' });
    await task(t, 'carol', { title: "Aujourd'hui", dueOn: '2026-12-12' });
    await task(t, 'carol', { title: 'Demain', dueOn: '2026-12-13' });
    await task(t, 'carol', { title: 'Sans date' });
    const done = await task(t, 'carol', { title: 'Faite', dueOn: '2026-12-11' });
    await t.post('carol', `/api/tasks/${done.id}/complete`);
    const todo = (await t.get('carol', '/api/todo?limit=5')).body;
    expect(todo.count).toBe(2);
    expect(todo.items.map((i: any) => i.title)).toEqual(['En retard', "Aujourd'hui"]);
    expect(todo.items[0]).toMatchObject({
      due: '2026-12-10T08:00:00.000Z',
      actions: [{ id: 'done', label: 'Marquer comme fait', method: 'POST', style: 'primary' }],
    });
    expect(todo.items[1].due).toBe('2026-12-12T00:00:00.000Z');
    // Home's button is the app's own call
    const action = todo.items[0].actions[0];
    expect((await t.call('carol', action.method, action.path)).body.status).toBe('done');
    expect((await t.get('carol', '/api/todo')).body.count).toBe(1);
    expect((await t.get('carol', '/api/todo')).body.items[0].actions[0].label).toBe('Marquer comme fait');
    expect((await t.call('carol', 'GET', '/api/todo?limit=1')).body.items).toHaveLength(1);
    expect((await t.get('dave', '/api/todo')).body).toEqual({ count: 0, items: [] });
    expect((await t.get(null, '/api/todo')).status).toBe(401);
  });

  it('serves the health check and the public config', async () => {
    expect((await t.get(null, '/api/health')).body).toEqual({ status: 'ok', app: 'tasks' });
    const config = await fetch(`${t.url}/config.json`);
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({ app: 'tasks', clientId: 'tasks-web' });
    expect((await t.get('alice', '/api/config')).body).toMatchObject({
      canCreateProject: true,
      customStatuses: true,
      timezone: 'Europe/Paris',
      projectVisibility: 'invitation',
      archiveRetentionMonths: 24,
      defaultStatusNames: { todo: 'À faire', in_progress: 'En cours', blocked: 'Bloquée', done: 'Terminée' },
    });
  });
});

describe('reminders', () => {
  it('fire once per task and due date, when their time came', async () => {
    const a = await task(t, 'alice', {
      title: 'Veille',
      dueOn: '2026-12-14',
      dueTime: '10:00',
      reminder: { daysBefore: 1, atTime: '09:00' },
    });
    const b = await task(t, 'alice', {
      title: 'Une heure avant',
      dueOn: '2026-12-12',
      dueTime: '14:30',
      reminder: { minutesBefore: 60 },
    });
    const c = await task(t, 'alice', {
      title: 'Plus tard',
      dueOn: '2026-12-20',
      reminder: { daysBefore: 2 },
    });
    t.clock.freeze('2026-12-12T10:00:00Z'); // 11:00 in Paris
    expect(await t.jobs.remind()).toBe(0);
    t.clock.freeze('2026-12-12T12:15:00Z'); // 13:15, the hour before 14:30 has not come
    expect(await t.jobs.remind()).toBe(0);
    t.clock.freeze('2026-12-12T12:31:00Z'); // 13:31 in Paris: the hour before 14:30 came
    expect(await t.jobs.remind()).toBe(1);
    expect(await t.jobs.remind()).toBe(0);
    const reminded = (await t.outbox('app.tunako.tasks.task.reminded')).at(-1);
    expect(reminded?.data).toMatchObject({
      taskUrn: b.urn,
      assigneeId: 'alice',
      dueOn: '2026-12-12',
      dueTime: '14:30',
      minutesBefore: 60,
    });
    t.clock.freeze('2026-12-13T08:30:00Z'); // 09:30 in Paris: the day before `a`, at 09:00
    expect(await t.jobs.remind()).toBe(1);
    expect((await t.outbox('app.tunako.tasks.task.reminded')).at(-1)?.data).toMatchObject({
      taskUrn: a.urn,
      minutesBefore: 1500,
    });
    // a new date means a new reminder, a done task none
    await t.patch('alice', `/api/tasks/${a.id}`, { dueOn: '2026-12-15' });
    t.clock.freeze('2026-12-14T08:30:00Z');
    expect(await t.jobs.remind()).toBe(1);
    await t.post('alice', `/api/tasks/${c.id}/complete`);
    t.clock.freeze('2026-12-19T08:30:00Z');
    expect(await t.jobs.remind()).toBe(0);
    t.clock.freeze('2026-12-12T10:00:00Z');
  });
});

describe('the admin', () => {
  it('is for administrators: settings, journal and handovers', async () => {
    expect((await t.get('alice', '/api/admin/settings')).status).toBe(403);
    expect((await t.get('alice', '/api/admin/audit')).status).toBe(403);
    const settings = (await t.get('root', '/api/admin/settings')).body;
    expect(settings).toEqual({
      archiveRetentionMonths: 24,
      customStatuses: true,
      projectVisibility: 'invitation',
      projectCreation: { who: 'everyone' },
      offerChatChannel: true,
      offerDriveFolder: true,
      handoverOnDeparture: true,
      notifyOnDisabledAccounts: true,
      externalAssignees: false,
    });
    expect((await t.put('alice', '/api/admin/settings', settings)).status).toBe(403);
    expect(
      (await t.put('root', '/api/admin/settings', { ...settings, archiveRetentionMonths: 0 })).status,
    ).toBe(400);
    expect(
      (await t.put('root', '/api/admin/settings', { ...settings, projectVisibility: 'nobody' })).status,
    ).toBe(400);
    const changed = await t.put('root', '/api/admin/settings', { ...settings, archiveRetentionMonths: 60 });
    expect(changed.body.archiveRetentionMonths).toBe(60);
    const journal = (await t.get('root', '/api/admin/audit?type=settings.changed')).body;
    expect(journal.items[0]).toMatchObject({ type: 'settings.changed', actorId: 'root' });
    expect(journal.items[0].detail.after.archiveRetentionMonths).toBe(60);
    expect(journal.items[0].detail.before.archiveRetentionMonths).toBe(24);
    await t.put('root', '/api/admin/settings', { ...settings, archiveRetentionMonths: 24 });
  });
});

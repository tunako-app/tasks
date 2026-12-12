import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type FakeApp, fakeApp, project, startTasks, type TestTasks, task } from './helpers';

let t: TestTasks;
let chat: FakeApp;
let drive: FakeApp;
beforeAll(async () => {
  chat = await fakeApp();
  drive = await fakeApp();
  t = await startTasks({ peers: { chat: chat.url, drive: drive.url } });
  await t.seedOrg(['alice', 'bob', 'carol', 'dave', 'root'], { hr: ['hana'], admin: ['root'] });
});
afterAll(async () => {
  await t.stop();
  await chat.close();
  await drive.close();
});

describe('a project', () => {
  it('has an owner, roles for people and groups, and OpenFGA tuples', async () => {
    await t.grant([{ user: 'user:carol', relation: 'member', object: 'team:commerce' }]);
    const p = await project(t, 'alice', {
      name: 'Chantier Verdier 2027',
      color: '#c4623f',
      startDate: '2026-11-04',
      endDate: '2027-06-30',
      members: [
        { subjectType: 'user', subjectId: 'bob', role: 'editor' },
        { subjectType: 'team', subjectId: 'commerce', role: 'reader' },
      ],
    });
    expect(p).toMatchObject({
      name: 'Chantier Verdier 2027',
      kind: 'project',
      status: 'active',
      role: 'owner',
      ownerId: 'alice',
    });
    expect(p.statusNames).toEqual({
      todo: 'À faire',
      in_progress: 'En cours',
      blocked: 'Bloquée',
      done: 'Terminée',
    });
    expect(await t.fga.check('user:alice', 'can_admin', `project:${p.id}`)).toBe(true);
    expect(await t.fga.check('user:bob', 'can_edit', `project:${p.id}`)).toBe(true);
    // carol is in the group `commerce`: she reads, through the group, and a later member would too
    expect(await t.fga.check('user:carol', 'viewer', `project:${p.id}`)).toBe(true);
    expect(await t.fga.check('user:carol', 'can_edit', `project:${p.id}`)).toBe(false);
    expect(await t.fga.check('user:dave', 'viewer', `project:${p.id}`)).toBe(false);

    expect((await t.get('carol', `/api/projects/${p.id}`)).body.role).toBe('reader');
    expect((await t.get('dave', `/api/projects/${p.id}`)).status).toBe(403);
    // same answer whether it exists or not
    expect((await t.get('dave', '/api/projects/00000000-0000-4000-8000-000000000000')).status).toBe(403);

    const created = (await t.outbox('app.tunako.tasks.project.created')).at(-1);
    expect(created?.data).toMatchObject({
      projectUrn: p.urn,
      name: 'Chantier Verdier 2027',
      kind: 'project',
      ownerId: 'alice',
    });
    const grants = (await t.outbox('app.tunako.tasks.project.members.changed')).at(-1);
    expect(grants?.data.grants).toEqual(
      expect.arrayContaining([
        { subjectType: 'user', subjectId: 'alice', role: 'owner' },
        { subjectType: 'user', subjectId: 'bob', role: 'editor' },
        { subjectType: 'team', subjectId: 'commerce', role: 'reader' },
      ]),
    );
  });

  it('lists what the caller may see, by status and kind', async () => {
    const p = await project(t, 'alice', { name: 'Liste visible' });
    await project(t, 'alice', { name: 'Équipe Support', kind: 'team' });
    const mine = (await t.get('alice', '/api/projects')).body;
    expect(mine.items.map((x: any) => x.name)).toEqual(
      expect.arrayContaining(['Liste visible', 'Équipe Support']),
    );
    expect((await t.get('alice', '/api/projects?kind=team')).body.items.map((x: any) => x.name)).toEqual([
      'Équipe Support',
    ]);
    expect((await t.get('alice', '/api/projects?q=visible')).body.items).toHaveLength(1);
    expect((await t.get('dave', '/api/projects')).body.items.map((x: any) => x.name)).not.toContain(
      'Liste visible',
    );
    expect((await t.get('alice', `/api/projects/${p.id}`)).body.progress).toEqual({
      total: 0,
      done: 0,
      overdue: 0,
    });
  });

  it('is made by editors only: a reader creates no task in it', async () => {
    const p = await project(t, 'alice', {
      name: 'Droits',
      members: [
        { subjectType: 'user', subjectId: 'bob', role: 'editor' },
        { subjectType: 'user', subjectId: 'carol', role: 'reader' },
      ],
    });
    expect((await t.post('bob', '/api/tasks', { title: 'Par Bob', projectId: p.id })).status).toBe(201);
    expect((await t.post('carol', '/api/tasks', { title: 'Par Carol', projectId: p.id })).status).toBe(403);
    expect((await t.post('dave', '/api/tasks', { title: 'Par Dave', projectId: p.id })).status).toBe(403);
    const mine = await task(t, 'bob', { title: 'Visible de la lectrice', projectId: p.id });
    // she reads and comments, she cannot change anything
    expect((await t.get('carol', `/api/tasks/${mine.id}`)).body.can).toEqual({ edit: false, comment: true });
    expect((await t.patch('carol', `/api/tasks/${mine.id}`, { title: 'Vandalisme' })).status).toBe(403);
    expect((await t.del('carol', `/api/tasks/${mine.id}`)).status).toBe(403);
    expect((await t.patch('bob', `/api/tasks/${mine.id}`, { title: 'Renommée' })).status).toBe(200);
    // the project sees nobody else's task
    expect((await t.get('dave', `/api/tasks?projectId=${p.id}`)).body.items).toEqual([]);
  });

  it('is changed by its owner, with its own status names when the admin allows them', async () => {
    const p = await project(t, 'alice', { name: 'Statuts' });
    const renamed = await t.patch('alice', `/api/projects/${p.id}`, {
      statusNames: { todo: 'À planifier', in_progress: 'En fabrication', done: 'Livré' },
      wipLimits: { in_progress: 3 },
      description: 'Pose en janvier',
    });
    expect(renamed.body.statusNames).toEqual({
      todo: 'À planifier',
      in_progress: 'En fabrication',
      blocked: 'Bloquée',
      done: 'Livré',
    });
    expect(renamed.body).toMatchObject({ wipLimits: { in_progress: 3 }, description: 'Pose en janvier' });
    const made = await task(t, 'alice', { title: 'Une tâche', projectId: p.id });
    expect(made.statusLabel).toBe('À planifier');
    await t.patch('alice', `/api/tasks/${made.id}`, { status: 'in_progress' });
    // events and filters keep the logical status
    expect((await t.outbox('app.tunako.tasks.task.updated')).at(-1)?.data).toMatchObject({
      status: 'in_progress',
      statusLabel: 'En fabrication',
    });
    expect((await t.get('alice', `/api/tasks?projectId=${p.id}&status=in_progress`)).body.items).toHaveLength(
      1,
    );
    expect((await t.patch('alice', `/api/projects/${p.id}`, { statusNames: { todo: '' } })).status).toBe(400);
    expect((await t.patch('alice', `/api/projects/${p.id}`, { wipLimits: { todo: 0 } })).status).toBe(400);
    expect((await t.patch('alice', `/api/projects/${p.id}`, { name: 'Pas moi' })).status).toBe(200);
    // an editor is not the owner
    await t.put('alice', `/api/projects/${p.id}/members`, [
      { subjectType: 'user', subjectId: 'alice', role: 'owner' },
      { subjectType: 'user', subjectId: 'bob', role: 'editor' },
    ]);
    expect((await t.patch('bob', `/api/projects/${p.id}`, { name: 'Volé' })).status).toBe(403);
  });

  it('refuses custom status names when the admin turned them off, and puts the default ones back', async () => {
    const p = await project(t, 'alice', { name: 'Noms' });
    await t.patch('alice', `/api/projects/${p.id}`, { statusNames: { done: 'Livré' } });
    const settings = (await t.get('root', '/api/admin/settings')).body;
    expect((await t.put('root', '/api/admin/settings', { ...settings, customStatuses: false })).status).toBe(
      200,
    );
    expect((await t.get('alice', `/api/projects/${p.id}`)).body.statusNames.done).toBe('Terminée');
    expect((await t.patch('alice', `/api/projects/${p.id}`, { statusNames: { done: 'Fini' } })).status).toBe(
      400,
    );
    expect((await t.get('alice', '/api/config')).body.customStatuses).toBe(false);
    await t.put('root', '/api/admin/settings', { ...settings, customStatuses: true });
  });

  it('keeps sections in order and moves tasks between them', async () => {
    const p = await project(t, 'alice', { name: 'Sections' });
    const prep = (await t.post('alice', `/api/projects/${p.id}/sections`, { name: 'Préparation' })).body;
    const pose = (await t.post('alice', `/api/projects/${p.id}/sections`, { name: 'Pose' })).body;
    const first = (await t.post('alice', `/api/projects/${p.id}/sections`, { name: 'Étude', position: 0 }))
      .body;
    expect((await t.get('alice', `/api/projects/${p.id}/sections`)).body.map((s: any) => s.name)).toEqual([
      'Étude',
      'Préparation',
      'Pose',
    ]);
    const a = await task(t, 'alice', { title: 'A', projectId: p.id, sectionId: prep.id });
    const b = await task(t, 'alice', { title: 'B', projectId: p.id, sectionId: prep.id });
    const c = await task(t, 'alice', { title: 'C', projectId: p.id, sectionId: prep.id });
    expect([a.position, b.position, c.position]).toEqual([0, 1, 2]);
    // C goes first in its section
    await t.patch('alice', `/api/tasks/${c.id}`, { position: 0 });
    const order = (await t.get('alice', `/api/tasks?sectionId=${prep.id}`)).body.items.map(
      (x: any) => x.title,
    );
    expect(order).toEqual(['C', 'A', 'B']);
    // B moves to Pose
    const moved = await t.patch('alice', `/api/tasks/${b.id}`, { sectionId: pose.id });
    expect(moved.body.sectionId).toBe(pose.id);
    expect(
      (await t.get('alice', `/api/projects/${p.id}`)).body.sections.map((s: any) => [s.name, s.taskCount]),
    ).toEqual([
      ['Étude', 0],
      ['Préparation', 2],
      ['Pose', 1],
    ]);
    // deleting a section hands its tasks to another
    expect((await t.del('alice', `/api/sections/${prep.id}?moveTo=${pose.id}`)).status).toBe(204);
    expect((await t.get('alice', `/api/tasks?sectionId=${pose.id}`)).body.items).toHaveLength(3);
    expect(
      (await t.patch('alice', `/api/sections/${first.id}`, { name: 'Étude préalable', position: 1 })).body,
    ).toMatchObject({
      name: 'Étude préalable',
      position: 1,
    });
    // a section of another project is refused
    const other = await project(t, 'alice', { name: 'Autre' });
    expect(
      (await t.post('alice', '/api/tasks', { title: 'x', projectId: other.id, sectionId: pose.id })).status,
    ).toBe(400);
  });

  it('keeps labels by project, and never two with the same name', async () => {
    const p = await project(t, 'alice', { name: 'Étiquettes' });
    const urgent = (
      await t.post('alice', `/api/projects/${p.id}/labels`, { name: 'Urgent client', color: '#d64545' })
    ).body;
    expect(
      (await t.post('alice', `/api/projects/${p.id}/labels`, { name: 'urgent CLIENT', color: '#000000' }))
        .status,
    ).toBe(409);
    expect((await t.post('alice', `/api/projects/${p.id}/labels`, { name: 'x', color: 'red' })).status).toBe(
      400,
    );
    const made = await task(t, 'alice', { title: 'Étiquetée', projectId: p.id, labelIds: [urgent.id] });
    expect(made.labels).toEqual([
      { id: urgent.id, projectId: p.id, name: 'Urgent client', color: '#d64545' },
    ]);
    expect(
      (await t.get('alice', `/api/tasks?projectId=${p.id}&labelId=${urgent.id}`)).body.items,
    ).toHaveLength(1);
    const other = await project(t, 'alice', { name: 'Autre projet' });
    expect(
      (await t.post('alice', '/api/tasks', { title: 'x', projectId: other.id, labelIds: [urgent.id] }))
        .status,
    ).toBe(400);
    expect(
      (await t.patch('alice', `/api/labels/${urgent.id}`, { name: 'Client urgent', color: '#d64545' })).body
        .name,
    ).toBe('Client urgent');
    expect((await t.del('alice', `/api/labels/${urgent.id}`)).status).toBe(204);
    expect((await t.get('alice', `/api/tasks/${made.id}`)).body.labels).toEqual([]);
  });

  it('moves a task to another project it may edit, sub-tasks following', async () => {
    const a = await project(t, 'alice', { name: 'Départ' });
    const b = await project(t, 'alice', { name: 'Arrivée' });
    const foreign = await project(t, 'bob', { name: 'Chez Bob' });
    const parent = await task(t, 'alice', { title: 'Parent', projectId: a.id });
    const child = await task(t, 'alice', { title: 'Enfant', parentId: parent.id });
    const moved = await t.patch('alice', `/api/tasks/${parent.id}`, { projectId: b.id });
    expect(moved.body).toMatchObject({ projectId: b.id, projectName: 'Arrivée' });
    expect((await t.get('alice', `/api/tasks/${child.id}`)).body.projectId).toBe(b.id);
    expect(await t.fga.check('user:alice', 'viewer', `task:${parent.id}`)).toBe(true);
    expect((await t.outbox('app.tunako.tasks.task.updated')).at(-1)?.data).toMatchObject({
      changed: ['project'],
      projectUrn: b.urn,
    });
    expect((await t.patch('alice', `/api/tasks/${parent.id}`, { projectId: foreign.id })).status).toBe(403);
    expect((await t.patch('alice', `/api/tasks/${child.id}`, { projectId: a.id })).status).toBe(400);
  });
});

describe('members', () => {
  it('are replaced as a whole, with an owner left, and the tuples follow', async () => {
    const p = await project(t, 'alice', { name: 'Équipe' });
    const members = [
      { subjectType: 'user', subjectId: 'alice', role: 'owner' },
      { subjectType: 'user', subjectId: 'bob', role: 'editor' },
      { subjectType: 'team', subjectId: 'atelier', role: 'reader' },
    ];
    const saved = await t.put('alice', `/api/projects/${p.id}/members`, members);
    expect(saved.status).toBe(200);
    expect(saved.body.map((m: any) => m.subjectId)).toEqual(['alice', 'bob', 'atelier']);
    expect(await t.fga.check('user:bob', 'can_edit', `project:${p.id}`)).toBe(true);
    await t.grant([{ user: 'user:dave', relation: 'member', object: 'team:atelier' }]);
    expect(await t.fga.check('user:dave', 'viewer', `project:${p.id}`)).toBe(true);

    expect(
      (
        await t.put('alice', `/api/projects/${p.id}/members`, [
          { subjectType: 'user', subjectId: 'bob', role: 'editor' },
        ])
      ).status,
    ).toBe(400);
    expect((await t.put('bob', `/api/projects/${p.id}/members`, members)).status).toBe(403);

    await t.put('alice', `/api/projects/${p.id}/members`, [
      { subjectType: 'user', subjectId: 'alice', role: 'owner' },
      { subjectType: 'user', subjectId: 'bob', role: 'reader' },
    ]);
    expect(await t.fga.check('user:bob', 'can_edit', `project:${p.id}`)).toBe(false);
    expect(await t.fga.check('user:bob', 'viewer', `project:${p.id}`)).toBe(true);
    expect(await t.fga.check('user:dave', 'viewer', `project:${p.id}`)).toBe(false);
    const changed = (await t.outbox('app.tunako.tasks.project.members.changed')).at(-1);
    expect(changed?.data.previousGrants).toEqual(
      expect.arrayContaining([{ subjectType: 'team', subjectId: 'atelier', role: 'reader' }]),
    );
    expect(changed?.data.grants).not.toEqual(
      expect.arrayContaining([{ subjectType: 'team', subjectId: 'atelier', role: 'reader' }]),
    );
  });

  it('are visible to everyone when the admin says so', async () => {
    const settings = (await t.get('root', '/api/admin/settings')).body;
    await t.put('root', '/api/admin/settings', { ...settings, projectVisibility: 'everyone' });
    const open = await project(t, 'alice', { name: 'Ouvert à tous' });
    expect(open.visibleToAll).toBe(true);
    expect(await t.fga.check('user:dave', 'viewer', `project:${open.id}`)).toBe(true);
    expect((await t.get('dave', '/api/projects')).body.items.map((x: any) => x.name)).toContain(
      'Ouvert à tous',
    );
    expect((await t.outbox('app.tunako.tasks.project.members.changed')).at(-1)?.data.grants).toEqual(
      expect.arrayContaining([{ subjectType: 'organization', subjectId: 'acme', role: 'reader' }]),
    );
    await t.put('root', '/api/admin/settings', { ...settings, projectVisibility: 'invitation' });
    // a personal list is never open to all
    const mine = await project(t, 'alice', { name: 'Perso', kind: 'personal' });
    expect(await t.fga.check('user:dave', 'viewer', `project:${mine.id}`)).toBe(false);
  });
});

describe('who may create a project', () => {
  it('follows the admin rule: everybody, or the members of chosen groups', async () => {
    const settings = (await t.get('root', '/api/admin/settings')).body;
    await t.grant([{ user: 'user:bob', relation: 'member', object: 'team:direction' }]);
    await t.put('root', '/api/admin/settings', {
      ...settings,
      projectCreation: { who: 'groups', teamIds: ['direction'] },
    });
    expect((await t.get('bob', '/api/config')).body.canCreateProject).toBe(true);
    expect((await t.get('dave', '/api/config')).body.canCreateProject).toBe(false);
    expect((await t.post('bob', '/api/projects', { name: 'Direction' })).status).toBe(201);
    expect((await t.post('dave', '/api/projects', { name: 'Refusé' })).status).toBe(403);
    expect((await t.post('dave', '/api/projects', { name: 'Refusé', kind: 'team' })).status).toBe(403);
    // everybody has a personal list
    expect((await t.post('dave', '/api/projects', { name: 'Ma liste', kind: 'personal' })).status).toBe(201);
    await t.put('root', '/api/admin/settings', { ...settings, projectCreation: { who: 'everyone' } });
  });
});

describe('a personal list', () => {
  it('is invisible to everybody else, even to a member of the organization', async () => {
    const mine = await project(t, 'carol', { name: 'Liste personnelle', kind: 'personal' });
    expect((await t.get('alice', `/api/projects/${mine.id}`)).status).toBe(403);
    expect((await t.get('carol', '/api/projects?kind=personal')).body.items).toHaveLength(1);
    expect(
      (await t.get('alice', '/api/projects?kind=personal')).body.items.map((x: any) => x.name),
    ).not.toContain('Liste personnelle');
    const made = await task(t, 'carol', { title: 'Secret', projectId: mine.id });
    expect((await t.get('alice', `/api/tasks/${made.id}`)).status).toBe(403);
    // and it announces nothing
    expect((await t.outbox('app.tunako.tasks.project.created')).map((e) => e.data.name)).not.toContain(
      'Liste personnelle',
    );
  });
});

describe('archiving', () => {
  it('makes a project read only until it is purged, and may be undone', async () => {
    const p = await project(t, 'alice', { name: 'À archiver' });
    const made = await task(t, 'alice', {
      title: 'Ancienne',
      projectId: p.id,
      recurrence: { freq: 'daily' },
    });
    expect((await t.post('bob', `/api/projects/${p.id}/archive`)).status).toBe(403);
    const archived = await t.post('alice', `/api/projects/${p.id}/archive`);
    expect(archived.body.status).toBe('archived');
    expect(archived.body.purgeAt).toBeTruthy();
    expect((await t.post('alice', `/api/projects/${p.id}/archive`)).status).toBe(200);
    expect((await t.get('alice', '/api/projects')).body.items.map((x: any) => x.name)).not.toContain(
      'À archiver',
    );
    expect(
      (await t.get('alice', '/api/projects?status=archived')).body.items.map((x: any) => x.name),
    ).toContain('À archiver');
    expect((await t.patch('alice', `/api/tasks/${made.id}`, { title: 'Non' })).status).toBe(409);
    expect((await t.post('alice', '/api/tasks', { title: 'Non', projectId: p.id })).status).toBe(409);
    expect((await t.post('alice', `/api/tasks/${made.id}/complete`)).status).toBe(409);
    expect((await t.patch('alice', `/api/projects/${p.id}`, { name: 'Non' })).status).toBe(409);
    expect((await t.get('alice', `/api/search?q=Ancienne`)).body).toEqual([]);
    expect((await t.get('alice', `/api/search?q=Ancienne&archived=true`)).body).toHaveLength(1);
    expect((await t.del('alice', `/api/projects/${p.id}/archive`)).body.status).toBe('done');
    expect((await t.patch('alice', `/api/tasks/${made.id}`, { title: 'Oui' })).status).toBe(200);
  });

  it('is deleted at once by its owner, with its tasks announced, Drive and Chat untouched', async () => {
    const p = await project(t, 'alice', { name: 'À supprimer' });
    const made = await task(t, 'alice', { title: 'Dedans', projectId: p.id });
    expect((await t.del('alice', `/api/projects/${p.id}`)).status).toBe(409);
    await t.post('alice', `/api/projects/${p.id}/archive`);
    expect((await t.del('bob', `/api/projects/${p.id}`)).status).toBe(403);
    expect((await t.del('alice', `/api/projects/${p.id}`)).status).toBe(204);
    const gone = (await t.outbox('app.tunako.tasks.task.deleted')).map((e) => e.subject);
    expect(gone).toContain(made.urn);
    expect((await t.outbox('app.tunako.tasks.project.deleted')).map((e) => e.subject)).toContain(p.urn);
    expect((await t.get('alice', `/api/projects/${p.id}`)).status).toBe(403);
    expect(chat.calls.filter((c) => c.method === 'DELETE')).toEqual([]);
    expect(drive.calls.filter((c) => c.method === 'DELETE')).toEqual([]);
  });

  it('is purged by the retention, not before, and never when the retention is "jamais"', async () => {
    const old = await project(t, 'alice', { name: 'Vieux' });
    const young = await project(t, 'alice', { name: 'Jeune' });
    await task(t, 'alice', { title: 'Vieille tâche', projectId: old.id });
    await t.post('alice', `/api/projects/${old.id}/archive`);
    await t.post('alice', `/api/projects/${young.id}/archive`);
    await t.db.query("UPDATE projects SET archived_at = now() - interval '25 months' WHERE id = $1", [
      old.id,
    ]);
    await t.db.query("UPDATE projects SET archived_at = now() - interval '23 months' WHERE id = $1", [
      young.id,
    ]);
    const settings = (await t.get('root', '/api/admin/settings')).body;
    // the admin sees how many would go before saving
    const dry = await t.put('root', '/api/admin/settings?dryRun=true', {
      ...settings,
      archiveRetentionMonths: 12,
    });
    expect(dry.body.wouldPurge).toBeGreaterThanOrEqual(2);
    expect((await t.get('root', '/api/admin/settings')).body.archiveRetentionMonths).toBe(24);
    await t.put('root', '/api/admin/settings', { ...settings, archiveRetentionMonths: null });
    expect(await t.jobs.purge()).toBe(0);
    await t.put('root', '/api/admin/settings', { ...settings, archiveRetentionMonths: 24 });
    expect(await t.jobs.purge()).toBeGreaterThanOrEqual(1);
    expect((await t.get('alice', `/api/projects/${old.id}`)).status).toBe(403);
    expect((await t.get('alice', `/api/projects/${young.id}`)).status).toBe(200);
    expect((await t.get('root', '/api/admin/audit?type=purge.run')).body.items.length).toBeGreaterThanOrEqual(
      1,
    );
  });
});

describe('duplicating', () => {
  it('copies sections, labels, status names and the open tasks, not the members or the links', async () => {
    const p = await project(t, 'alice', {
      name: 'Modèle de chantier',
      members: [{ subjectType: 'user', subjectId: 'bob', role: 'editor' }],
    });
    await t.patch('alice', `/api/projects/${p.id}`, { statusNames: { done: 'Livré' } });
    const section = (await t.post('alice', `/api/projects/${p.id}/sections`, { name: 'Pose' })).body;
    const label = (
      await t.post('alice', `/api/projects/${p.id}/labels`, { name: 'Client', color: '#3b82f6' })
    ).body;
    const open = await task(t, 'alice', {
      title: 'Ouverte',
      projectId: p.id,
      sectionId: section.id,
      labelIds: [label.id],
      dueOn: '2026-12-20',
      checklist: ['Une case'],
    });
    await task(t, 'alice', { title: 'Sous-tâche', parentId: open.id });
    const finished = await task(t, 'alice', { title: 'Terminée', projectId: p.id });
    await t.post('alice', `/api/tasks/${finished.id}/complete`);

    const copy = (await t.post('carol', `/api/projects/${p.id}/duplicate`, {})).status;
    expect(copy).toBe(403); // carol sees nothing of it
    const dup = await t.post('alice', `/api/projects/${p.id}/duplicate`, { name: 'Copie A' });
    expect(dup.body).toMatchObject({});
    expect(dup.status, JSON.stringify(dup.body)).toBe(201);
    expect(dup.body).toMatchObject({
      name: 'Copie A',
      ownerId: 'alice',
      statusNames: { done: 'Livré' },
      driveFolderUrn: null,
      chatChannelUrn: null,
    });
    expect(dup.body.sections.map((s: any) => s.name)).toEqual(['Pose']);
    expect(dup.body.labels.map((l: any) => l.name)).toEqual(['Client']);
    const tasks = (await t.get('alice', `/api/tasks?projectId=${dup.body.id}`)).body.items;
    expect(tasks.map((x: any) => x.title).sort()).toEqual(['Ouverte', 'Sous-tâche']);
    expect(tasks.find((x: any) => x.title === 'Ouverte')).toMatchObject({
      dueOn: '2026-12-20',
      labels: [{ name: 'Client' }],
    });
    expect(tasks.find((x: any) => x.title === 'Sous-tâche').parentId).toBe(
      tasks.find((x: any) => x.title === 'Ouverte').id,
    );
    expect((await t.get('bob', `/api/projects/${dup.body.id}`)).status).toBe(403);
    const all = await t.post('alice', `/api/projects/${p.id}/duplicate`, {
      name: 'Copie B',
      includeDone: true,
    });
    expect((await t.get('alice', `/api/tasks?projectId=${all.body.id}`)).body.items).toHaveLength(3);
  });
});

describe('the Drive folder and the Chat channel', () => {
  it("are made with the project, with the creator's token, and linked", async () => {
    drive.on('GET /api/folders', () => ({
      body: [{ id: 'space1', spaceKind: 'personal', urn: 'urn:tunako:acme:drive:folder:space1' }],
    }));
    drive.on('POST /api/folders', (c) => ({
      status: 201,
      body: { id: 'f77', urn: 'urn:tunako:acme:drive:folder:f77', name: c.body.name },
    }));
    chat.on('POST /api/channels', (c) => ({
      status: 201,
      body: { id: c.body.name, urn: `urn:tunako:acme:chat:channel:${c.body.name}`, name: c.body.name },
    }));
    const p = await project(t, 'alice', {
      name: 'Salon Maison et Objet, janvier 2027',
      members: [
        { subjectType: 'user', subjectId: 'bob', role: 'editor' },
        { subjectType: 'team', subjectId: 'commerce', role: 'reader' },
      ],
      createDriveFolder: true,
      createChatChannel: true,
    });
    expect(p.driveFolderUrn).toBe('urn:tunako:acme:drive:folder:f77');
    expect(p.chatChannelUrn).toBe('urn:tunako:acme:chat:channel:salon-maison-et-objet-janvier-2027');
    const made = chat.calls.find((c) => c.path === '/api/channels');
    expect(made?.auth).toMatch(/^Bearer /);
    expect(made?.body).toMatchObject({
      name: 'salon-maison-et-objet-janvier-2027',
      visibility: 'private',
      memberIds: ['alice', 'bob'],
      teamIds: ['commerce'],
      linkedProjectUrn: p.urn,
      createDriveFolder: false,
    });
    expect(drive.calls.find((c) => c.method === 'POST')?.body).toMatchObject({
      name: 'Salon Maison et Objet, janvier 2027',
      parentId: 'space1',
    });
    // the folder's rights are the project's
    expect(await t.fga.check(`project:${p.id}#can_edit`, 'editor', 'folder:f77')).toBe(true);
    expect(await t.fga.check('user:bob', 'can_edit', 'folder:f77')).toBe(true);
    expect(await t.fga.check('user:carol', 'viewer', 'folder:f77')).toBe(true);
    expect(await t.fga.check('user:dave', 'viewer', 'folder:f77')).toBe(false);
    const created = (await t.outbox('app.tunako.tasks.project.created')).at(-1);
    expect(created?.data).toMatchObject({
      driveFolderUrn: p.driveFolderUrn,
      chatChannelUrn: p.chatChannelUrn,
    });
  });

  it('never refuse the project when Chat or Drive is away: a warning says so', async () => {
    chat.on('POST /api/channels', () => ({ status: 409, body: { error: 'exists' } }));
    drive.on('GET /api/folders', () => ({ status: 503 }));
    const res = await t.post('alice', '/api/projects', {
      name: 'Malgré tout',
      createDriveFolder: true,
      createChatChannel: true,
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ driveFolderUrn: null, chatChannelUrn: null });
    expect(res.body.warnings).toHaveLength(2);
  });

  it('are offered only when the app is enabled and the admin offers them', async () => {
    const settings = (await t.get('root', '/api/admin/settings')).body;
    await t.put('root', '/api/admin/settings', { ...settings, offerChatChannel: false });
    expect((await t.get('alice', '/api/config')).body).toMatchObject({
      offerChatChannel: false,
      offerDriveFolder: true,
    });
    const before = chat.calls.length;
    const res = await t.post('alice', '/api/projects', { name: 'Sans canal', createChatChannel: true });
    expect(res.body.chatChannelUrn).toBeNull();
    expect(chat.calls.length).toBe(before);
    await t.put('root', '/api/admin/settings', { ...settings, offerChatChannel: true });
  });

  it('can be unlinked, linked again to one the caller may use, and shows an archived channel', async () => {
    const p = await project(t, 'alice', { name: 'Liens' });
    await t.grant([{ user: 'user:alice', relation: 'owner', object: 'folder:mine' }]);
    const linked = await t.patch('alice', `/api/projects/${p.id}`, {
      driveFolderUrn: 'urn:tunako:acme:drive:folder:mine',
    });
    expect(linked.body.driveFolderUrn).toBe('urn:tunako:acme:drive:folder:mine');
    expect(
      (
        await t.patch('alice', `/api/projects/${p.id}`, {
          driveFolderUrn: 'urn:tunako:acme:drive:folder:theirs',
        })
      ).status,
    ).toBe(403);
    expect(
      (await t.patch('alice', `/api/projects/${p.id}`, { driveFolderUrn: 'urn:tunako:acme:chat:channel:x' }))
        .status,
    ).toBe(400);
    expect(
      (await t.patch('alice', `/api/projects/${p.id}`, { driveFolderUrn: null })).body.driveFolderUrn,
    ).toBeNull();
    await t.grant([{ user: 'user:alice', relation: 'member', object: 'channel:general' }]);
    await t.patch('alice', `/api/projects/${p.id}`, {
      chatChannelUrn: 'urn:tunako:acme:chat:channel:general',
    });
    await t.publish('app.tunako.chat.channel.archived', 'urn:tunako:acme:chat:channel:general', {
      channelUrn: 'urn:tunako:acme:chat:channel:general',
      name: 'general',
      deleted: false,
      archivedBy: 'alice',
      driveFolderUrn: null,
      retainFilesDays: 0,
      refs: [],
    });
    await t.drained();
    expect((await t.get('alice', `/api/projects/${p.id}`)).body).toMatchObject({
      chatChannelUrn: 'urn:tunako:acme:chat:channel:general',
      chatChannelArchived: true,
    });
  });
});

describe('saved views', () => {
  it('are personal or shared with whoever views a project', async () => {
    const p = await project(t, 'alice', {
      name: 'Vues',
      members: [
        { subjectType: 'user', subjectId: 'bob', role: 'editor' },
        { subjectType: 'user', subjectId: 'carol', role: 'reader' },
      ],
    });
    const mine = await t.post('alice', '/api/views', {
      name: 'Mes retards',
      scope: 'personal',
      filter: { overdue: true },
    });
    expect(mine.status).toBe(201);
    const shared = await t.post('bob', '/api/views', {
      name: 'En retard · équipe',
      scope: 'project',
      projectId: p.id,
      layout: 'board',
      groupBy: 'status',
      filter: { overdue: true, status: ['todo', 'blocked'] },
    });
    expect(shared.body).toMatchObject({
      scope: 'project',
      projectId: p.id,
      layout: 'board',
      filter: { overdue: true, status: ['todo', 'blocked'] },
    });
    expect(
      (await t.post('carol', '/api/views', { name: 'x', scope: 'project', projectId: p.id, filter: {} }))
        .status,
    ).toBe(403);
    expect((await t.get('carol', `/api/views?projectId=${p.id}`)).body.map((v: any) => v.name)).toEqual([
      'En retard · équipe',
    ]);
    expect((await t.get('alice', '/api/views')).body.map((v: any) => v.name)).toEqual(
      expect.arrayContaining(['Mes retards', 'En retard · équipe']),
    );
    expect((await t.get('dave', '/api/views')).body).toEqual([]);
    expect(
      (await t.put('carol', `/api/views/${shared.body.id}`, { name: 'Volée', scope: 'personal', filter: {} }))
        .status,
    ).toBe(403);
    expect(
      (
        await t.put('bob', `/api/views/${shared.body.id}`, {
          name: 'Renommée',
          scope: 'project',
          projectId: p.id,
          filter: {},
        })
      ).body.name,
    ).toBe('Renommée');
    expect((await t.del('bob', `/api/views/${shared.body.id}`)).status).toBe(204);
    expect(
      (await t.post('alice', '/api/views', { name: 'x', scope: 'personal', filter: { status: ['asleep'] } }))
        .status,
    ).toBe(400);
  });
});

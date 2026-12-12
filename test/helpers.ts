import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { OpenFgaClient } from '@openfga/sdk';
import { APP_NAMES, type AppId, type AppName } from '@tunako/contracts';
import {
  buildEvent,
  Db,
  type EventType,
  Fga,
  Nats,
  subjectForType,
  TUNAKO_CONFIG,
  type TunakoConfig,
  TunakoModule,
  type Tuple,
} from '@tunako/nest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import pg from 'pg';
import { TaskCards } from '../src/cards';
import { Clock } from '../src/clock';
import { Jobs } from '../src/jobs';
import { INBOUND_DURABLE } from '../src/lifecycle/consumers';
import { TasksModule } from '../src/tasks.module';

// Real Postgres, NATS JetStream and OpenFGA (the platform stack: `npm run stack:services && npm run seed`).
// A test owns everything it creates (database, stream, subject prefix, OpenFGA store), thrown away at the end.
const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:5132/postgres';
const FGA_URL = process.env.TEST_OPENFGA_URL ?? 'http://127.0.0.1:5180';
// The platform checkout holds the authorization model: next to this repository, or inside it in CI.
const PLATFORM = [
  process.env.PLATFORM_DIR,
  join(__dirname, '../../platform'),
  join(__dirname, '../platform'),
].find((d): d is string => !!d && existsSync(join(d, 'stack/openfga/model.json')));
if (!PLATFORM)
  throw new Error('the platform checkout (stack/openfga/model.json) was not found: set PLATFORM_DIR');
const MODEL = JSON.parse(readFileSync(join(PLATFORM, 'stack/openfga/model.json'), 'utf8'), (_k, v) =>
  v === null ? undefined : v,
);

export const ALL_APPS: AppId[] = [
  'id',
  'home',
  'people',
  'drive',
  'mail',
  'chat',
  'notes',
  'tasks',
  'expenses',
  'crm',
  'sign',
  'vault',
  'devices',
];

export const waitFor = async (cond: () => Promise<boolean> | boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('waitFor timed out');
};

export interface Reply<T = any> {
  status: number;
  body: T;
}

export interface Call {
  method: string;
  path: string;
  query: Record<string, string>;
  auth: string | undefined;
  body: any;
}

type Handler = (call: Call) => { status?: number; body?: unknown };

/** A stand-in for another Tunako app (Chat, Drive, ID, a card endpoint): answers what a test told it to. */
export async function fakeApp() {
  const calls: Call[] = [];
  const routes = new Map<string, Handler>();
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const text = Buffer.concat(chunks).toString('utf8');
      const call: Call = {
        method: req.method ?? 'GET',
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        auth: req.headers.authorization,
        body: text ? JSON.parse(text) : undefined,
      };
      calls.push(call);
      const answer = routes.get(`${call.method} ${call.path}`)?.(call) ?? {
        status: 404,
        body: { error: 'no route' },
      };
      res.statusCode = answer.status ?? 200;
      res.setHeader('content-type', 'application/json');
      res.end(answer.body === undefined ? '' : JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    on: (route: string, h: Handler) => void routes.set(route, h),
    close: () => new Promise((r) => server.close(r)),
  };
}
export type FakeApp = Awaited<ReturnType<typeof fakeApp>>;

export type TestTasks = Awaited<ReturnType<typeof startTasks>>;

export async function startTasks(opts: { apps?: AppId[]; peers?: Partial<Record<AppName, string>> } = {}) {
  const id = randomBytes(4).toString('hex');
  const dbName = `tasks_test_${id}`;
  const storeName = `tasks-test-${id}`;
  process.env.TASKS_JOBS = 'off';

  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();

  const fgaAdmin = new OpenFgaClient({ apiUrl: FGA_URL });
  const storeId = (await fgaAdmin.createStore({ name: storeName })).id;
  await new OpenFgaClient({ apiUrl: FGA_URL, storeId }).writeAuthorizationModel(MODEL);

  // Tunako ID stand-in: a JWKS endpoint and a key to sign tokens with.
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const jwks: Server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((r) => jwks.listen(0, '127.0.0.1', r));

  // Every other app is a card endpoint that knows every object, unless a test gives it a fake of its own.
  const cards = await fakeApp();
  cards.on('GET /api/refs/describe', (c) => ({ body: { urn: c.query.urn, title: 'Un objet' } }));
  const appUrls = Object.fromEntries(APP_NAMES.map((a) => [a, opts.peers?.[a] ?? cards.url])) as Record<
    AppName,
    string
  >;
  const module = await Test.createTestingModule({
    imports: [
      TunakoModule.forRoot({
        app: 'tasks',
        migrationsDir: join(__dirname, '..', 'migrations'),
        cards: TaskCards,
        config: {
          databaseUrl: ADMIN_URL.replace(/\/postgres$/, `/${dbName}`),
          natsStream: `TEST_${id}`,
          natsSubjectPrefix: `tunakotest${id}`,
          openfgaUrl: FGA_URL,
          openfgaStoreName: storeName,
          oidcJwksUrl: `http://127.0.0.1:${(jwks.address() as AddressInfo).port}/jwks`,
          relay: false,
          enabledApps: opts.apps ?? ALL_APPS,
          appUrls,
        },
      }),
      TasksModule,
    ],
  }).compile();
  const app: INestApplication = module.createNestApplication();
  app.setGlobalPrefix('api', { exclude: ['config.json'] });
  await app.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

  const cfg = app.get<TunakoConfig>(TUNAKO_CONFIG);
  const db = app.get(Db);
  const nats = app.get(Nats);
  const fga = app.get(Fga);
  const clock = app.get(Clock);
  const jobs = app.get(Jobs);
  // A Saturday, the day of the mockups.
  clock.freeze('2026-12-12T10:00:00Z');

  const token = (userId: string, role?: string) =>
    new SignJWT({ name: userId, org: cfg.org, ...(role ? { role } : {}) })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(cfg.oidcIssuer)
      .setAudience(cfg.oidcResource)
      .setSubject(userId)
      .setExpirationTime('10m')
      .sign(privateKey);

  /** One API call as a user (`root` has the admin role claim); JSON answers are parsed. */
  async function call(user: string | null, method: string, path: string, body?: unknown): Promise<Reply> {
    const h: Record<string, string> = {};
    if (user) h.Authorization = `Bearer ${await token(user, user === 'root' ? 'admin' : undefined)}`;
    let payload: string | undefined;
    if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${url}${path}`, { method, headers: h, body: payload });
    const text = await res.text();
    const isJson = (res.headers.get('content-type') ?? '').includes('json');
    return { status: res.status, body: isJson && text ? JSON.parse(text) : text };
  }

  const org = `organization:${cfg.org}`;
  return {
    app,
    url,
    cfg,
    db,
    nats,
    fga,
    clock,
    jobs,
    token,
    call,
    org,
    cards,
    get: (user: string | null, path: string) => call(user, 'GET', path),
    post: (user: string | null, path: string, body?: unknown) => call(user, 'POST', path, body ?? {}),
    patch: (user: string | null, path: string, body: unknown) => call(user, 'PATCH', path, body),
    put: (user: string | null, path: string, body: unknown) => call(user, 'PUT', path, body),
    del: (user: string | null, path: string) => call(user, 'DELETE', path),
    grant: (t: Tuple[]) => fga.write(t),
    /** Members of the organization, plus the HR and the admins, as the shared stack would have them. */
    async seedOrg(members: string[], roles: { admin?: string[]; hr?: string[] } = {}) {
      const tuples: Tuple[] = members.map((u) => ({ user: `user:${u}`, relation: 'member', object: org }));
      for (const [role, users] of Object.entries(roles))
        for (const u of users ?? []) tuples.push({ user: `user:${u}`, relation: role, object: org });
      await fga.write(tuples);
    },
    /** The events this app stored in its outbox, oldest first. */
    async outbox(type?: string): Promise<Array<{ type: string; subject: string; data: any; actor: string }>> {
      const { rows } = await db.query<{ envelope: any }>('SELECT envelope FROM outbox ORDER BY seq');
      return rows
        .map((r) => ({
          type: r.envelope.type,
          subject: r.envelope.subject,
          data: r.envelope.data,
          actor: r.envelope.tunakoactor,
        }))
        .filter((e) => !type || e.type === type);
    },
    /** What another app publishes: straight into the stream, where the consumers read it. */
    async publish(type: EventType, subject: string, data: unknown, actor = 'system') {
      const event = buildEvent({
        org: cfg.org,
        app: type.split('.')[2],
        type,
        subject,
        actor,
        data: data as never,
      });
      const { js } = await nats.ready();
      await js.publish(subjectForType(type, cfg.natsSubjectPrefix), JSON.stringify(event), {
        msgID: event.id,
      });
      return event;
    },
    /** The inbound consumer has handled everything published so far. */
    async drained() {
      const { jsm } = await nats.ready();
      const last = (await jsm.streams.info(cfg.natsStream)).state.last_seq;
      await waitFor(async () => {
        const i = await jsm.consumers.info(cfg.natsStream, INBOUND_DURABLE);
        return i.num_pending === 0 && i.num_ack_pending === 0 && i.delivered.stream_seq >= last;
      });
    },
    async stop() {
      await app.close();
      await new Promise((r) => jwks.close(r));
      await cards.close();
      await new OpenFgaClient({ apiUrl: FGA_URL, storeId }).deleteStore();
      const a = new pg.Client({ connectionString: ADMIN_URL });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await a.end();
    },
  };
}

/** Makes a project as `by` and returns it. */
export async function project(p: TestTasks, by: string, fields: Record<string, unknown> = {}): Promise<any> {
  const res = await p.post(by, '/api/projects', { name: 'Chantier', ...fields });
  if (res.status !== 201) throw new Error(`project: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

/** Makes a task as `by` and returns it. */
export async function task(p: TestTasks, by: string, fields: Record<string, unknown> = {}): Promise<any> {
  const res = await p.post(by, '/api/tasks', { title: 'Une tâche', ...fields });
  if (![200, 201].includes(res.status)) throw new Error(`task: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

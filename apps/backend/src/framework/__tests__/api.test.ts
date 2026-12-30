import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import request from 'supertest';
import { z } from 'zod';
import { defineRoute, encryptedTexts, unreadableString } from '@xyne/spec';

const mockConfig = {
  env: 'test',
  cors: { origin: '*' },
  internal: { transitProxyIngressEnabled: false },
  enc: { enableDbEncryption: false },
  frontendUrl: 'https://app.example.com',
  slackFrontendUrl: '',
  allowedRedirectOrigins: '',
};
jest.mock('@/config/env', () => ({ config: mockConfig }));
// The redirect check's URL helpers: this request's frontend and backend, no trusted domains.
jest.mock('@/utils/publicUrls', () => ({
  getFrontendUrl: () => 'https://app.example.com',
  getBackendUrl: () => 'https://api.example.com',
  isTrustedOriginalHostname: () => false,
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/middleware/auth', () => ({
  authMiddleware: {
    authenticate: (req: Request, res: Response, next: NextFunction) => {
      const id = req.headers['x-test-user'];
      if (typeof id !== 'string') {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      req.user = { id, workspaceId: 'ws-1' } as Request['user'];
      next();
    },
    authenticateClawSession: (_req: Request, res: Response) => res.status(401).json({ error: 'Unauthorized' }),
    authenticateSessionOrClaw: () => (_req: Request, res: Response) => res.status(401).json({ error: 'Unauthorized' }),
  },
}));
// The steps every request gets in createApp, as pass-throughs (they need Redis/DB/OTel).
jest.mock('@/middleware/metricsMiddleware', () => ({ metricsMiddleware: (_q: unknown, _s: unknown, next: () => void) => next() }));
jest.mock('@/middleware/requestLogger', () => ({ requestLogger: (_q: unknown, _s: unknown, next: () => void) => next() }));
jest.mock('@/database/tenant/context', () => ({ tenantScopeMiddleware: (_q: unknown, _s: unknown, next: () => void) => next() }));
// Response encryption step: marks the responses it saw.
jest.mock('@/middleware/decryptionMiddleware', () => ({
  encryptResponseBodyMiddleware: (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('x-test-response-encryption', '1');
    next();
  },
  // Every typed request's input names its transit caller (the proxy, else the request's user).
  transitCaller: (req: Request) => (req.proxyClient ? { proxyClient: req.proxyClient } : {}),
}));
jest.mock('@/apps/middelware/authenticator', () => ({
  TRANSIT_PROXY_HEADER: 'x-xyne-transit-proxy',
  parseTransitProxyHeader: (value: unknown) => (value === 'ingress;1' ? { role: 'ingress', version: 1 } : undefined),
  authenticateApp: (req: Request, _res: Response, next: NextFunction) => {
    req.user = { id: 'bot-1', workspaceId: 'ws-1' } as Request['user'];
    (req as Request & { auth?: unknown }).auth = {
      appId: 'app1',
      installedAppId: 'inst-1',
      permissions: String(req.headers['x-test-scopes'] ?? '').split(',').filter(Boolean),
      permissionsStale: false,
    };
    next();
  },
}));
// Slack-compatible login: logs the bot in like authenticateApp and answers errors the Slack way
// (200 `{ ok: false, ... }`), as slackAuthenticateApp does.
jest.mock('@/apps/platform-adapters/slack/middleware', () => ({
  slackAuthenticateApp: (req: Request, res: Response, next: NextFunction) => {
    const originalStatus = res.status.bind(res);
    const originalJson = res.json.bind(res);
    let statusCode = 200;
    res.status = ((code: number) => {
      statusCode = code;
      return originalStatus(code);
    }) as Response['status'];
    res.json = ((body?: unknown) => {
      if (statusCode >= 400) {
        originalStatus(200);
        return originalJson({ ok: false, ...(body as object) });
      }
      return originalJson(body);
    }) as Response['json'];
    req.user = { id: 'bot-1', workspaceId: 'ws-1' } as Request['user'];
    next();
  },
}));
// Stand-in for the encryption pipeline: records that it ran and the body it was given, hands over
// derived facts, then runs the framework's afterTransform step as encryptedRoute does. A test sets
// `serviceAnswer` to stand in for a service that changes the body.
const encryptionRuns: string[] = [];
const serviceSaw: unknown[] = [];
/** Whether the stand-in says it transformed the body, as the real step does. */
let serviceTransformed = false;
let serviceAnswer: ((body: Record<string, unknown>) => Record<string, unknown>) | undefined;
jest.mock('@/middleware/encryptedRoute', () => ({
  // Keeps the real rule: no steps for proxy routes where the proxy is not deployed.
  encryptedRoute: (_contract: unknown, options: { transitProxyIngress?: boolean; afterTransform?: (req: Request, res: Response, next: NextFunction) => void }) =>
    options.transitProxyIngress && !mockConfig.internal.transitProxyIngressEnabled ? [] : [
    (req: Request, res: Response, next: NextFunction) => {
      if (serviceTransformed) res.locals.encTransformRequest = 'test';
      encryptionRuns.push(req.path);
      serviceSaw.push(req.body);
      if (serviceAnswer) req.body = serviceAnswer({ ...(req.body as Record<string, unknown>) });
      req.derived = { version: 2, fields: { note: { userIds: ['u-9'] } } } as Request['derived'];
      next();
    },
    ...(options.afterTransform ? [options.afterTransform] : []),
  ],
}));

// The record an app route acts on: an id starting `other-` is in another workspace than the bot's.
jest.mock('@/services/scopeParent', () => ({
  workspaceOfParent: async (parent: { id: string }) => (parent.id.startsWith('other-') ? 'ws-2' : 'ws-1'),
}));

import { controller, ContractError, group, html, implement, mountApi, mountRoute, mountTypedRoutes, redirect, type AccessCheck } from '../api';
import { currentJobParent } from '@/services/scopeContext';
import { createApp } from '../createApp';
import { contractGate, findContract } from '../contractGate';

/** createApp, plus what app.ts adds after it (untyped routes): must never run for typed requests. */
function makeApp(withGate = true) {
  const app = withGate ? createApp() : express();
  if (!withGate) mountTypedRoutes(app);
  app.use((_req, res, next) => {
    res.setHeader('x-test-app-ts', '1');
    next();
  });
  app.post('/legacy/ping', express.json(), (req, res) => {
    res.json({ legacy: true, body: req.body });
  });
  return app;
}

const echo = defineRoute({
  method: 'POST',
  path: '/test/echo/:id',
  params: z.object({ id: z.string().regex(/^\d+$/) }),
  body: z.object({ name: z.string().trim().min(1), note: z.string().optional() }),
  response: z.object({ id: z.string(), name: z.string(), keys: z.array(z.string()), user: z.string().nullable() }),
});
mountRoute(
  controller(echo, async ({ params, body, user }) => ({ id: params.id, name: body.name, keys: Object.keys(body), user: user?.id ?? null })),
  'session',
);

const seen: unknown[] = [];
const channelCheck: AccessCheck<{ channelId: string }> = async ({ body }) => {
  seen.push(body);
  const { channelId } = body as { channelId: string };
  if (channelId === 'forbidden') throw new ContractError(403, { error: 'Forbidden', message: 'no access' });
  return { channelId: `resolved-${channelId}` };
};

const appGroup = {
  post: defineRoute({
    method: 'POST',
    path: '/test/apps/post',
    body: z.object({ channelId: z.string().min(1), note: unreadableString().optional() }),
    sourceToDerived: { note: {} },
    response: z.object({ channel: z.string(), app: z.string().nullable(), facts: z.array(z.string()) }),
  }),
  fail: defineRoute({
    method: 'GET',
    path: '/test/apps/fail',
    response: z.object({}),
  }),
} as const;
const appPost = controller(
  appGroup.post,
  { checks: { channel: channelCheck }, parent: 'none' },
  async ({ access, app, derived }, reply) => {
    reply.status(201);
    return {
      channel: access.channel.channelId,
      app: app?.appId ?? null,
      facts: (derived?.fields as Record<string, { userIds?: string[] }> | undefined)?.note?.userIds ?? [],
    };
  },
);
const appFail = controller(appGroup.fail, async () => {
  throw new ContractError(409, { error: 'Conflict', code: 'TEST_CONFLICT' });
});
mountRoute(appPost, 'app');
mountRoute(appFail, 'public');

const sessionEncrypted = defineRoute({
  method: 'PUT',
  path: '/test/session/note',
  body: z.object({ note: unreadableString() }),
  sourceToDerived: { note: {} },
  response: z.object({ ok: z.boolean() }),
});
mountRoute(controller(sessionEncrypted, async () => ({ ok: true })), 'session');

/** An encrypted field next to plain ones, one of them nested: the handler echoes the plain ones. */
const sessionEncryptedPlain = defineRoute({
  method: 'POST',
  path: '/test/session/titled',
  body: z.object({ note: unreadableString(), title: z.string().trim().min(1), meta: z.object({ tag: z.string() }).optional() }),
  sourceToDerived: { note: {} },
  response: z.object({ title: z.string(), keys: z.array(z.string()) }),
});
mountRoute(
  controller(sessionEncryptedPlain, async ({ body }) => ({ title: body.title, keys: Object.keys(body).sort() })),
  'session',
);

/** An object whose texts are each encrypted: the handler echoes it as it got it. */
const sessionEncryptedTexts = defineRoute({
  method: 'POST',
  path: '/test/session/answer',
  body: z.object({ note: unreadableString().optional(), answer: encryptedTexts(z.record(z.string(), z.unknown())).optional() }),
  sourceToDerived: { note: {} },
  response: z.object({ answer: z.unknown() }),
});
mountRoute(controller(sessionEncryptedTexts, async ({ body }) => ({ answer: body.answer })), 'session');

mountRoute(
  controller(defineRoute({ method: 'GET', path: '/test/boom', response: z.object({}) }), async () => {
    throw new Error('boom');
  }),
  'public',
);

/** An upload (in memory, files of up to 4 bytes in the `file` field): its errors are the caller's. */
mountRoute(
  controller(
    defineRoute({ method: 'POST', path: '/test/upload', response: z.object({ size: z.number() }) }),
    { upload: multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 } }).single('file') },
    async ({ files }) => ({ size: files?.[0]?.size ?? 0 }),
  ),
  'public',
);

/** Status and headers are the controller's, at runtime (reply). */
const replied = defineRoute({
  method: 'POST',
  path: '/test/replied',
  body: z.object({ mode: z.enum(['created', 'plain', 'refused', 'bad']) }),
  response: z.object({ mode: z.string() }),
});
mountRoute(
  controller(replied, async ({ body }, reply) => {
    reply.header('Cache-Control', 'private, no-cache');
    if (body.mode === 'created') reply.status(201);
    if (body.mode === 'refused') throw new ContractError(409, { error: 'Conflict' });
    if (body.mode === 'bad') reply.status(400);
    return { mode: body.mode };
  }),
  'public',
);

const slackStyle = defineRoute({
  method: 'POST',
  path: '/test/slack/chat.thing',
  body: z.object({ ts: z.string().min(1) }),
  response: z.object({ ok: z.literal(true), ts: z.string() }),
});
mountRoute(
  controller(
    slackStyle,
    {
      invalidRequest: () => new ContractError(200, { ok: false, error: 'invalid_arguments' }),
      parent: 'none',
      checks: {
        gone: async ({ body }: { body: unknown }) => {
          if ((body as { ts: string }).ts === 'gone') throw new ContractError(404, { error: 'message_not_found' });
        },
      },
    },
    async ({ body }) => ({ ok: true as const, ts: body.ts }),
  ),
  'slack-app',
);

/** Cookies: only the contract's, a trailing `*` matching a prefix. */
/** App routes' records: the record the handler's internal calls are for, after an await. */
const parentAfterAwait = async () => {
  await new Promise((resolve) => setTimeout(resolve, 1));
  const parent = currentJobParent();
  return parent ? `${parent.kind}:${parent.id}` : 'none';
};
const appParented = defineRoute({
  method: 'POST',
  path: '/test/apps/parented',
  body: z.object({ channelId: z.string().optional(), conversationId: z.string().optional() }),
  response: z.object({ parent: z.string() }),
});
mountRoute(
  controller(
    appParented,
    { parent: [{ kind: 'conversation', from: 'body.conversationId' }, { kind: 'channel', from: 'body.channelId' }] },
    async () => ({ parent: await parentAfterAwait() }),
  ),
  'app',
);
const appNoRecord = defineRoute({ method: 'GET', path: '/test/apps/no-record', response: z.object({ parent: z.string() }) });
mountRoute(controller(appNoRecord, { parent: 'none' }, async () => ({ parent: await parentAfterAwait() })), 'app');
const slackParented = defineRoute({
  method: 'POST',
  path: '/test/slack/parented',
  body: z.object({ channel: z.string().optional() }),
  response: z.object({ ok: z.literal(true), parent: z.string() }),
});
mountRoute(
  controller(
    slackParented,
    { invalidRequest: () => new ContractError(200, { ok: false, error: 'invalid_arguments' }), parent: { kind: 'channel', from: 'body.channel' } },
    async () => ({ ok: true as const, parent: await parentAfterAwait() }),
  ),
  'slack-app',
);

const withCookie = defineRoute({
  method: 'POST',
  path: '/test/cookie',
  body: z.object({ name: z.string() }),
  response: z.object({ ok: z.boolean() }),
  cookies: ['xyne_session', 'xyne_ws_*'],
});
mountRoute(
  controller(withCookie, async ({ body }, reply) => {
    reply.cookie(body.name, 'v', { httpOnly: true });
    return { ok: true };
  }),
  'public',
);

/** A refusal with its own headers and cookies, and a body that has only a `message`. */
const refusing = defineRoute({ method: 'POST', path: '/test/refusing', response: z.object({}), cookies: ['xyne_session'] });
mountRoute(
  controller(refusing, async (_input, reply) => {
    reply.header('Cache-Control', 'no-store');
    throw new ContractError(429, { message: 'Too many attempts' }, [{ clear: 'xyne_session' }], { 'Retry-After': '30' });
  }),
  'public',
);

/** Redirects: only for a contract that allows them, and only to an allowed target. */
const redirecting = defineRoute({ method: 'GET', path: '/test/redirect', query: z.object({ to: z.string() }), response: z.object({}), redirect: true });
mountRoute(controller(redirecting, async ({ query }) => redirect(query.to)), 'public');
const notRedirecting = defineRoute({ method: 'GET', path: '/test/not-redirecting', response: z.object({}) });
mountRoute(controller(notRedirecting, async () => redirect('/settings') as never), 'public');

/** An HTML page, for a contract that allows it. */
const page = defineRoute({ method: 'GET', path: '/test/page', response: z.object({}), html: true });
mountRoute(controller(page, async () => html('<p>done</p>')), 'public');

/** A group turned off for this deployment: not mounted. */
const offGroup = { off: defineRoute({ method: 'GET', path: '/test/off', response: z.object({}) }) } as const;
const offController = controller(offGroup.off, async () => ({}));
mountApi(implement(offGroup, group({ enabled: () => false }, { off: offController }) as never));

beforeEach(() => {
  encryptionRuns.length = 0;
  serviceSaw.length = 0;
  serviceAnswer = undefined;
  serviceTransformed = false;
  seen.length = 0;
  mockConfig.internal.transitProxyIngressEnabled = false;
});

describe('contract gate matching', () => {
  it('matches the exact address, strict and case-sensitive, like Express', () => {
    expect(findContract('POST', '/api/test/echo/42')).toBe(echo);
    expect(findContract('POST', '/api/test/echo/42/')).toBeUndefined();
    expect(findContract('POST', '/api/Test/echo/42')).toBeUndefined();
    expect(findContract('POST', '/api/test/echo')).toBeUndefined();
    expect(findContract('GET', '/api/test/echo/42')).toBeUndefined();
  });

  it('answers HEAD from the GET contract', () => {
    expect(findContract('HEAD', '/api/test/apps/fail')).toBe(appGroup.fail);
  });
});

describe('contract gate', () => {
  function gated() {
    const app = express();
    app.use(contractGate());
    app.use((req, res) => {
      res.json({ contract: req.apiContract?.key ?? null });
    });
    return app;
  }

  it('tags typed requests with their contract', async () => {
    expect((await request(gated()).post('/api/test/echo/1')).body).toEqual({ contract: 'POST /test/echo/:id' });
  });

  it('passes OPTIONS (CORS preflight) through untagged', async () => {
    const res = await request(gated()).options('/api/test/echo/1');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ contract: null });
  });

  it('answers 404 for untyped /api addresses in any case, and leaves other paths alone', async () => {
    expect((await request(gated()).get('/api/legacy/thing')).status).toBe(404);
    expect((await request(gated()).get('/API/legacy/thing')).status).toBe(404);
    expect((await request(gated()).post('/api/test/echo/1')).status).toBe(200);
    expect((await request(gated()).get('/health')).status).toBe(200);
  });
});

describe('typed routes', () => {
  it('hands the handler the checked body (trimmed, unknown keys dropped), default session login', async () => {
    const res = await request(makeApp())
      .post('/api/test/echo/42')
      .set('x-test-user', 'u-1')
      .send({ name: '  Ada  ', extra: 'dropped' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: '42', name: 'Ada', keys: ['name'], user: 'u-1' });
  });

  it('requires session login by default', async () => {
    const res = await request(makeApp()).post('/api/test/echo/42').send({ name: 'Ada' });
    expect(res.status).toBe(401);
  });

  it('answers 400 VALIDATION_ERROR for a body or params that break the contract', async () => {
    const bad = await request(makeApp()).post('/api/test/echo/42').set('x-test-user', 'u-1').send({ name: '' });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ error: 'Validation error', code: 'VALIDATION_ERROR' });
    const badParam = await request(makeApp()).post('/api/test/echo/abc').set('x-test-user', 'u-1').send({ name: 'Ada' });
    expect(badParam.status).toBe(400);
  });

  it('does not serve other cases or a trailing slash', async () => {
    const app = makeApp();
    expect((await request(app).post('/api/test/echo/42/').set('x-test-user', 'u-1').send({ name: 'a' })).status).toBe(404);
    expect((await request(app).post('/api/TEST/echo/42').set('x-test-user', 'u-1').send({ name: 'a' })).status).toBe(404);
  });

  it('is not reachable without the contract gate', async () => {
    const res = await request(makeApp(false)).post('/api/test/echo/42').set('x-test-user', 'u-1').send({ name: 'Ada' });
    expect(res.status).toBe(404);
  });

  it('runs access checks after validation, on the checked body, and gives their results to the handler', async () => {
    const app = makeApp();
    const invalid = await request(app).post('/api/test/apps/post').send({ channelId: '' });
    expect(invalid.status).toBe(400);
    expect(seen).toHaveLength(0);

    const ok = await request(app).post('/api/test/apps/post').send({ channelId: 'c1', junk: true });
    expect(ok.status).toBe(201);
    expect(ok.body).toEqual({ channel: 'resolved-c1', app: 'app1', facts: [] });
    expect(seen).toEqual([{ channelId: 'c1' }]);

    const denied = await request(app).post('/api/test/apps/post').send({ channelId: 'forbidden' });
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ error: 'Forbidden', message: 'no access' });
  });

  it('sends a ContractError as its status and body', async () => {
    const res = await request(makeApp()).get('/api/test/apps/fail');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Conflict', code: 'TEST_CONFLICT' });
  });
});

describe('encryption pipeline', () => {
  it('always runs for session routes with an encryption contract', async () => {
    const res = await request(makeApp()).put('/api/test/session/note').set('x-test-user', 'u-1').send({ note: 'hi' });
    expect(res.status).toBe(200);
    expect(encryptionRuns).toEqual(['/test/session/note']);
  });

  // The flag is read when the route is mounted, like the branch's whenTransitProxyIngress.
  it('gives the service the body as sent, and the handler the service\'s answer checked against the contract', async () => {
    serviceAnswer = (body) => ({ ...body, title: '  From the service  ', added: 'by the service' });
    const res = await request(makeApp())
      .post('/api/test/session/titled')
      .set('x-test-user', 'u-1')
      .send({ note: 'secret', title: '  Ada  ', junk: true });
    expect(res.status).toBe(200);
    // The service got the client's body untouched (not trimmed, unknown keys kept)...
    expect(serviceSaw).toEqual([{ note: 'secret', title: '  Ada  ', junk: true }]);
    // ...and the handler its answer as the contract describes it (trimmed, unknown keys dropped).
    expect(res.body).toEqual({ title: 'From the service', keys: ['note', 'title'] });
  });

  it('answers 500 when the service\'s answer does not fit the contract', async () => {
    serviceAnswer = (body) => ({ ...body, title: 42 });
    const res = await request(makeApp()).post('/api/test/session/titled').set('x-test-user', 'u-1').send({ note: 'secret', title: 'Ada' });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal server error', code: 'ENC_TRANSFORM_CONTRACT_VIOLATION' });
  });

  it('refuses ciphertext in a plain field, at any depth, after the service', async () => {
    const cipher = `ENC:v1|tk-abc|${'A'.repeat(44)}`;
    serviceAnswer = (body) => ({ ...body, meta: { tag: cipher } });
    const res = await request(makeApp()).post('/api/test/session/titled').set('x-test-user', 'u-1').send({ note: 'secret', title: 'Ada' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'ENC_CONTRACT_VIOLATION', field: 'meta' });
  });

  it('hands over an object whose texts are ciphertext, and refuses a readable text in it', async () => {
    const cipher = `ENC:v1|tk-abc|${'A'.repeat(44)}`;
    serviceTransformed = true;
    const send = () => request(makeApp()).post('/api/test/session/answer').set('x-test-user', 'u-1').send({ answer: { a: 'x' } });
    const answer = { summary: cipher, score: 7, ok: true, empty: '', nested: { list: [cipher, 1] } };
    serviceAnswer = () => ({ answer });
    const taken = await send();
    expect(taken.status).toBe(200);
    expect(taken.body).toEqual({ answer });
    serviceAnswer = () => ({ answer: { ...answer, nested: { list: ['readable'] } } });
    const refused = await send();
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'ENC_CONTRACT_VIOLATION' });
  });

  it('still refuses a client body that breaks the contract before calling the service', async () => {
    const res = await request(makeApp()).post('/api/test/session/titled').set('x-test-user', 'u-1').send({ note: 'secret', title: '' });
    expect(res.status).toBe(400);
    expect(serviceSaw).toEqual([]);
  });

  it('skips app routes when the ingress transit proxy is not deployed', async () => {
    const res = await request(makeApp()).post('/api/test/apps/post').send({ channelId: 'c1' });
    expect(res.status).toBe(201);
    expect(encryptionRuns).toEqual([]);
  });
});

describe('with the ingress transit proxy deployed', () => {
  it('/apps routes refuse calls that did not come through the proxy, and run the encryption pipeline', async () => {
    jest.resetModules();
    mockConfig.internal.transitProxyIngressEnabled = true;
    const { controller: freshController, mountRoute: freshMountRoute } = await import('../api');
    const { createApp: freshCreateApp } = await import('../createApp');
    const shared = await import('@xyne/shared');
    const contract = shared.defineRoute({
      method: 'POST',
      path: '/apps/test/proxied',
      body: z.object({ note: shared.unreadableString().optional() }),
      sourceToDerived: { note: {} },
      response: z.object({ facts: z.array(z.string()) }),
    });
    freshMountRoute(
      freshController(contract, { parent: 'none' }, async ({ derived }) => ({
        facts: (derived?.fields as Record<string, { userIds?: string[] }> | undefined)?.note?.userIds ?? [],
      })),
      'app',
    );
    const app = freshCreateApp();

    const direct = await request(app).post('/api/apps/test/proxied').send({ note: 'x' });
    expect(direct.status).toBe(403);
    expect(direct.body).toMatchObject({ code: 'TRANSIT_PROXY_REQUIRED' });
    expect(encryptionRuns).toEqual([]);

    const res = await request(app).post('/api/apps/test/proxied').set('x-xyne-transit-proxy', 'ingress;1').send({ note: 'x' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ facts: ['u-9'] });
    expect(encryptionRuns).toEqual(['/apps/test/proxied']);
  });
});

describe('cookies, redirects and pages', () => {
  it('sets a cookie the contract lists (a trailing * matches a prefix)', async () => {
    const app = makeApp();
    const session = await request(app).post('/api/test/cookie').send({ name: 'xyne_session' });
    expect(session.status).toBe(200);
    expect(String(session.headers['set-cookie'])).toContain('xyne_session=v');
    const workspace = await request(app).post('/api/test/cookie').send({ name: 'xyne_ws_abc_token' });
    expect(String(workspace.headers['set-cookie'])).toContain('xyne_ws_abc_token=v');
  });

  it('refuses a cookie the contract does not list, as a server error, without setting it', async () => {
    const res = await request(makeApp()).post('/api/test/cookie').send({ name: 'other' });
    expect(res.status).toBe(500);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('sends a refusal with its headers and cookies, and a message-only body as it is', async () => {
    const res = await request(makeApp()).post('/api/test/refusing').send({});
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ message: 'Too many attempts' });
    expect(res.headers['retry-after']).toBe('30');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(String(res.headers['set-cookie'])).toContain('xyne_session=;');
  });

  it('redirects to a path on this site or this site\'s frontend, and refuses any other target', async () => {
    const app = makeApp();
    const path = await request(app).get('/api/test/redirect?to=/settings');
    expect(path.status).toBe(302);
    expect(path.headers.location).toBe('/settings');
    const frontend = await request(app).get('/api/test/redirect?to=https://app.example.com/done');
    expect(frontend.headers.location).toBe('https://app.example.com/done');
    expect((await request(app).get('/api/test/redirect?to=https://evil.example.org/')).status).toBe(500);
    expect((await request(app).get('/api/test/redirect?to=//evil.example.org/')).status).toBe(500);
  });

  it('refuses a redirect from a contract that does not allow one', async () => {
    expect((await request(makeApp()).get('/api/test/not-redirecting')).status).toBe(500);
  });

  it('sends an HTML page for a contract that allows it', async () => {
    const res = await request(makeApp()).get('/api/test/page');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toBe('<p>done</p>');
  });

  it('does not mount a group that is off', () => {
    expect(findContract('GET', '/api/test/off')).toBeUndefined();
  });
});

describe('reply: status and headers, decided by the controller', () => {
  it('answers 200 by default and the status the controller set, with its headers', async () => {
    const app = makeApp();
    const plain = await request(app).post('/api/test/replied').send({ mode: 'plain' });
    expect(plain.status).toBe(200);
    expect(plain.headers['cache-control']).toBe('private, no-cache');
    const created = await request(app).post('/api/test/replied').send({ mode: 'created' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ mode: 'created' });
  });

  it('sends the headers set before a thrown ContractError with it', async () => {
    const res = await request(makeApp()).post('/api/test/replied').send({ mode: 'refused' });
    expect(res.status).toBe(409);
    expect(res.headers['cache-control']).toBe('private, no-cache');
  });

  it('refuses a non-2xx reply.status as a server error (refusals are ContractErrors)', async () => {
    const res = await request(makeApp()).post('/api/test/replied').send({ mode: 'bad' });
    expect(res.status).toBe(500);
  });
});

describe('the routes file', () => {
  it('stops startup when a route has another route\'s controller, or none', () => {
    expect(() => mountApi(implement(appGroup, { post: appPost, fail: appPost as never }))).toThrow(/controller made for this route/);
    expect(() => mountApi(implement(appGroup, { post: appPost } as never))).toThrow(/no entry/);
  });
});

describe('Slack-compatible routes', () => {
  it('answer a body that breaks the contract with the route\'s invalidRequest, not the default 400', async () => {
    const res = await request(makeApp()).post('/api/test/slack/chat.thing').send({});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: false, error: 'invalid_arguments' });
  });

  it('answer refusals the Slack way (HTTP 200, ok: false) and success as the handler returns it', async () => {
    const app = makeApp();
    const refused = await request(app).post('/api/test/slack/chat.thing').send({ ts: 'gone' });
    expect(refused.status).toBe(200);
    expect(refused.body).toEqual({ ok: false, error: 'message_not_found' });
    const ok = await request(app).post('/api/test/slack/chat.thing').send({ ts: '123.456' });
    expect(ok.body).toEqual({ ok: true, ts: '123.456' });
  });

  it('match a dotted Slack method name exactly', () => {
    expect(findContract('POST', '/api/test/slack/chat.thing')).toBe(slackStyle);
    expect(findContract('POST', '/api/test/slack/chatxthing')).toBeUndefined();
  });
});

describe('the record an app route acts on', () => {
  it('runs the handler, awaited work included, with the record the request names', async () => {
    const app = makeApp();
    expect((await request(app).post('/api/test/apps/parented').send({ channelId: 'c1' })).body).toEqual({ parent: 'channel:c1' });
    // The first entry whose id is present wins.
    expect((await request(app).post('/api/test/apps/parented').send({ channelId: 'c1', conversationId: 'conv-1' })).body).toEqual({ parent: 'conversation:conv-1' });
  });

  it("runs a route that names none ('none') with the caller's own user row", async () => {
    expect((await request(makeApp()).get('/api/test/apps/no-record')).body).toEqual({ parent: 'user:bot-1' });
  });

  it('refuses a request that names no record with 400, in the route\'s wire format', async () => {
    const res = await request(makeApp()).post('/api/test/apps/parented').send({ channelId: '' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    const slack = await request(makeApp()).post('/api/test/slack/parented').send({});
    expect(slack.status).toBe(200);
    expect(slack.body).toEqual({ ok: false, error: 'invalid_arguments' });
  });

  it('refuses a record of another workspace with 403 (Slack: access_denied)', async () => {
    const res = await request(makeApp()).post('/api/test/apps/parented').send({ channelId: 'other-c1' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'FORBIDDEN' });
    const slack = await request(makeApp()).post('/api/test/slack/parented').send({ channel: 'other-c1' });
    expect(slack.status).toBe(200);
    expect(slack.body).toEqual({ ok: false, error: 'access_denied' });
    expect((await request(makeApp()).post('/api/test/slack/parented').send({ channel: 'c1' })).body).toEqual({ ok: true, parent: 'channel:c1' });
  });

  it('stops startup for an app route that declares no record, naming the route', () => {
    const undeclared = defineRoute({ method: 'GET', path: '/test/apps/undeclared', response: z.object({}) });
    expect(() => mountRoute(controller(undeclared, async () => ({})), 'app')).toThrow(/GET \/test\/apps\/undeclared: an `app` route must declare/);
    expect(() => mountRoute(controller(undeclared, async () => ({})), 'slack-app')).toThrow(/`slack-app` route must declare/);
    expect(() => mountRoute(controller(undeclared, async () => ({})), 'session')).not.toThrow();
  });
});

describe('upload errors', () => {
  it('answer a file over the limit as 413 with multer\'s message', async () => {
    const res = await request(makeApp()).post('/api/test/upload').attach('file', Buffer.from('too big'), 'a.txt');
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ success: false, error: 'File too large' });
  });

  it('answer an unexpected file field as 400 with multer\'s message', async () => {
    const res = await request(makeApp()).post('/api/test/upload').attach('other', Buffer.from('ok'), 'a.txt');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, error: 'Unexpected file field' });
  });

  it('answer a broken multipart body as 400 with busboy\'s message', async () => {
    const res = await request(makeApp())
      .post('/api/test/upload')
      .set('Content-Type', 'multipart/form-data; boundary=xyz')
      .send('--xyz\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\nab');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, error: 'Unexpected end of form' });
  });

  it('still take a file within the limit', async () => {
    const res = await request(makeApp()).post('/api/test/upload').attach('file', Buffer.from('ok'), 'a.txt');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ size: 2 });
  });
});

describe('typed routes depend on nothing app.ts adds', () => {
  it('a typed request gets the common steps and its own, and never reaches what app.ts adds after createApp', async () => {
    const res = await request(makeApp()).post('/api/test/echo/42').set('x-test-user', 'u-1').send({ name: 'Ada' });
    expect(res.status).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff'); // helmet, from createApp
    expect(res.headers['x-test-response-encryption']).toBe('1'); // the route's own step
    expect(res.headers['x-test-app-ts']).toBeUndefined();
  });

  it('an untyped request goes on to what app.ts adds, with the common steps', async () => {
    const res = await request(makeApp()).post('/legacy/ping').send({ a: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ legacy: true, body: { a: 1 } });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-test-app-ts']).toBe('1');
  });

  it('an unexpected error gets a generic answer inside the route, never its own text', async () => {
    const res = await request(makeApp()).get('/api/test/boom');
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ success: false, error: 'Internal server error' });
    expect(JSON.stringify(res.body)).not.toContain('boom');
    expect(res.headers['x-test-app-ts']).toBeUndefined();
  });
});

// Type-level checks (tsc --noEmit): the routes file places every route's own controller.
function typeChecks() {
  // @ts-expect-error a contract without `redirect: true` cannot answer a redirect
  controller(echo, async () => redirect('/settings'));
  // @ts-expect-error a contract without `html: true` cannot answer a page
  controller(echo, async () => html('<p></p>'));
  // @ts-expect-error `fail` is missing
  implement(appGroup, { post: appPost });
  // @ts-expect-error made for `post`, placed as `fail`
  implement(appGroup, { post: appPost, fail: appPost });
  implement(appGroup, { post: appPost, fail: appFail });
  // @ts-expect-error a route with encrypted fields must say where they are stored
  controller(sessionEncrypted, async () => ({ ok: true }));
  // @ts-expect-error the controller gets no req
  controller(echo, async ({ req }) => ({ id: req, name: '', keys: [], user: null }));
  // @ts-expect-error the answer must fit the contract
  controller(echo, async () => ({ id: 1 }));
}
void typeChecks;

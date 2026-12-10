import { pipeline } from 'node:stream/promises';
import express, { type Request, type Response, type Router } from 'express';
import {
  createWorkflowRouter,
  type RouteAccess,
  type RouteDefinition,
  type RouteRequest,
  type RouteResponse,
} from '@xyne/workflow-sdk';
import { logger } from '@/utils/logger';
import { webhookLimiter } from '@/middleware/rateLimiters';
import { workflowAttachmentUpload } from '@/middleware/upload';
import { ShareableEntityType } from '@xyne/shared';
import { appResourceAccessService } from '@/services/appResourceAccessService';
import { persistence, workflowRuntime } from './runtime';
import { attrsOf } from './utils';
import type { AuthenticatedUser } from '@/types/express';
import type { XyneCtx } from './types';

/**
 * A workflow or folder name must be a well-formed string.
 *
 * Ported from xyne-search, where a JSON object arrived here as `{"$ne":"test"}` — a
 * NoSQL-injection probe — and crashed the analytics UI on `name.toLowerCase()`. The
 * character set is deliberately conservative: it covers every real name while refusing
 * the shapes that turn a name into a payload.
 */
const NAME_PATTERN = /^[A-Za-z0-9 _()+-]+$/;

/** The workflow a run belongs to, for the upload scope check and the app attachment guard. */
export const workflowOfExecution = async (id: unknown): Promise<string | undefined> => {
  if (typeof id !== 'string' || id === '') return undefined;
  return (await persistence.getExecution(id))?.workflowId ?? undefined;
};

/**
 * The SDK is generic over the caller's ctx and never inspects it. Ours comes from the
 * authenticated principal (a session, or a bot token's user) — never from the request body.
 */
export const ctxOf = (user: AuthenticatedUser | undefined): XyneCtx => {
  if (!user?.id || !user?.workspaceId) {
    throw new Error('workflows router: no authenticated principal on the request');
  }
  return { userId: user.id, workspaceId: user.workspaceId };
};

const ctxFromRequest = (req: Request): XyneCtx => ctxOf(req.user);

/**
 * Routes that create a resource must carry the tenant it belongs to.
 *
 * Injected here from the session and **overwriting anything the client sent**: the SDK
 * passes `attributes` through to the persistence adapter opaquely, so a browser-supplied
 * value would decide which workspace a workflow lands in. `createdByUserId` is consumed at
 * create to stamp ownership and is not persisted.
 */
const ATTRIBUTE_INJECTED_ROUTES = new Set(['POST /workflows', 'POST /folders', 'POST /credentials']);

/** Mirrors the SDK's `str()`: blank counts as absent. */
export const nonBlank = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v : undefined;

/**
 * How to find the workflow a request acts on, for the routes a bot calls (src/api/apps/workflows):
 * `undefined` is refused as "not found". Re-check on an SDK bump.
 *
 * A trigger names its workflow in the path. A conversation names it only when it starts; after
 * that it is identified by the run it created, so the workflow behind it is looked up. A wait is
 * answered on a run, likewise. Either way the same check follows: in this workspace, attached to
 * this install (assertTriggerableWorkflow).
 */
export type WorkflowUnderTest = () => Promise<string | undefined>;

/** The install behind a bot token (authenticateApp's `req.auth`), or null. */
const installedAppIdOf = (req: Request): string | null => {
  const auth = (req as { auth?: { installedAppId?: unknown } }).auth;
  return typeof auth?.installedAppId === 'string' ? auth.installedAppId : null;
};

/**
 * The authorization the SDK skips: the handler discards its `auth` and calls
 * `triggerWebhookV2Public`, which by its own documentation "intentionally bypasses caller
 * authorization". The workflow must be in the caller's workspace AND attached to this app.
 *
 * Both lookups always run, so "no such workflow", "not yours" and "not attached" give the
 * same 404 at the same cost and cannot be told apart.
 */
export const assertTriggerableWorkflow = async (
  installedAppId: string | null,
  ctx: XyneCtx,
  find: WorkflowUnderTest,
): Promise<void> => {
  const workflowId = await find();
  const [workflow, attached] = await Promise.all([
    workflowId ? persistence.getWorkflow(workflowId) : Promise.resolve(null),
    workflowId && installedAppId
      ? appResourceAccessService.isAttached({
          workspaceId: ctx.workspaceId,
          installedAppId,
          entityType: ShareableEntityType.WORKFLOW,
          entityId: workflowId,
        })
      : Promise.resolve(false),
  ]);

  const ownedByCaller =
    workflow !== null && attrsOf(workflow.attributes)?.workspaceId === ctx.workspaceId;

  if (ownedByCaller && !attached) {
    // A bare 404 and the wrapper only logs at 5xx, so this is the only trace an admin gets.
    logger.warn(
      `[workflows] install ${String(installedAppId)} is not attached to workflow ${String(workflowId)}`,
    );
  }

  if (!ownedByCaller || !attached) {
    throw Object.assign(new Error('Workflow not found'), { statusCode: 404 });
  }
};

/**
 * The attachment check's refusal as status and body: its own 404, or for anything unexpected a
 * logged 500 `Internal error`. Shared by the Express guard below and the typed routes' check.
 */
export const attachmentRefusal = (err: unknown, key: string): { status: number; body: { error: string } } => {
  const status = (err as { statusCode?: number }).statusCode ?? 500;
  if (status >= 500) logger.error(`[workflows] ${key} guard failed`, err);
  return { status, body: { error: status < 500 ? (err as Error).message : 'Internal error' } };
};

/**
 * assertTriggerableWorkflow as Express middleware, for a multipart route's upload step: it runs
 * before the parser, which writes files to storage as it parses, so an unattached app is refused
 * before it stores a byte (the workflow or run is named in the path).
 */
export const triggerableWorkflowGuard =
  (key: string, find: (req: Request) => Promise<string | undefined>): express.RequestHandler =>
  (req, res, next) => {
    void Promise.resolve()
      .then(() => assertTriggerableWorkflow(installedAppIdOf(req), ctxFromRequest(req), () => find(req)))
      .then(
        () => next(),
        (err: unknown) => {
          const refusal = attachmentRefusal(err, key);
          res.status(refusal.status).json(refusal.body);
        },
      );
  };

export const resolveWorkflowUploadScope: express.RequestHandler = (req, res, next) => {
  void (async () => {
    const fromSession = req.user?.workspaceId;
    if (fromSession) {
      (req as { workflowUploadWorkspaceId?: string }).workflowUploadWorkspaceId = fromSession;
      next();
      return;
    }

    const execId = req.params['execId'];
    if (typeof execId === 'string' && execId !== '') {
      const workflowId = await workflowOfExecution(execId);
      const workflow = workflowId ? await persistence.getWorkflow(workflowId) : null;
      const workspaceId = attrsOf(workflow?.attributes)?.workspaceId;
      if (workspaceId) {
        (req as { workflowUploadWorkspaceId?: string }).workflowUploadWorkspaceId = workspaceId;
        next();
        return;
      }
    }

    // No session and no run to inherit from: refuse before reading a byte.
    res.status(404).json({ error: 'Not found' });
  })().catch(next);
};

/** What a package route reads off a request: Express's, or a typed route's checked input. */
export type RouteRequestParts = {
  params: Record<string, string>;
  query: Record<string, string | string[] | undefined>;
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
  files: readonly Express.Multer.File[] | undefined;
};

export const buildRouteRequest = (parts: RouteRequestParts, rawBodyRoute: boolean): RouteRequest => {
  const body: unknown = parts.body;

  if (body && typeof body === 'object' && !Array.isArray(body) && 'name' in body) {
    const rawName = (body as Record<string, unknown>)['name'];
    if (rawName !== undefined && rawName !== null) {
      if (typeof rawName !== 'string' || !NAME_PATTERN.test(rawName)) {
        throw Object.assign(
          new Error('`name` may contain only letters, digits, spaces, and _ ( ) + -'),
          { statusCode: 400 },
        );
      }
    }
  }

  // Multer streamed each part into storage as it parsed; a route sees the
  // reference, never the bytes. `path` is the key it filed under.
  const multerFiles = parts.files ?? [];
  const files = multerFiles.map((f) => ({
    fieldName: f.fieldname,
    attachment: {
      name: f.originalname,
      mimeType: f.mimetype,
      handle: f.path,
      size: f.size,
    },
  }));

  const rawBody = Buffer.isBuffer(body)
    ? new Uint8Array(body)
    : rawBodyRoute
      ? new Uint8Array()
      : undefined;

  return {
    params: parts.params,
    query: parts.query,
    body,
    headers: parts.headers,
    ...(files.length > 0 ? { files } : {}),
    ...(rawBody ? { rawBody } : {}),
  };
};

/**
 * A route's server-sent events (`response.stream`): its own headers (the conversation routes'
 * `X-Accel-Buffering: no`), the event-stream ones, then every frame as the package framed it.
 */
export const writeRouteStream = async (
  res: Response,
  response: RouteResponse & { stream: AsyncIterable<string> },
): Promise<void> => {
  if (response.headers) {
    for (const [k, v] of Object.entries(response.headers)) res.setHeader(k, v);
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  for await (const chunk of response.stream) res.write(chunk);
  res.end();
};

export const sendRouteResponse = async (
  res: Response,
  response: RouteResponse,
  routePath: string,
  downloadName: string,
): Promise<void> => {
  // SSE — the execution event stream.
  if (response.stream) {
    await writeRouteStream(res, { ...response, stream: response.stream });
    return;
  }

  if (response.headers) {
    for (const [k, v] of Object.entries(response.headers)) res.setHeader(k, v);
  }

  // Redirect (a signed attachment URL, if a storage adapter ever provides one).
  const location = response.headers?.['Location'];
  if (response.status >= 300 && response.status < 400 && location) {
    res.redirect(response.status, location);
    return;
  }

  if (response.bodyStream) {
    if (routePath === '/attachments') {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(downloadName)}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
    }
    res.status(response.status);
    await pipeline(response.bodyStream as NodeJS.ReadableStream, res);
    return;
  }

  if (response.body instanceof Uint8Array) {
    // Defence in depth. The SDK already sets these on /attachments, but this route emits
    // raw user-uploaded bytes: an uploaded HTML or SVG must never render in the app
    // origin. Re-asserting here means it holds even against an SDK version that stops.
    if (routePath === '/attachments') {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(downloadName)}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
    }
    res.status(response.status).end(Buffer.from(response.body));
    return;
  }

  const contentType = Object.entries(response.headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'content-type',
  )?.[1];
  if (typeof response.body === 'string' && contentType?.toLowerCase().startsWith('text/plain')) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.status(response.status).send(response.body);
    return;
  }

  res.status(response.status).json(response.body);
};

const PUBLIC_ALLOWED_ROUTES = new Set([
  'POST /webhooks/:workflowId',
  'GET /webhooks/:workflowId',
]);

const needsSession = (access: RouteAccess): boolean => {
  switch (access) {
    case 'session':
      return true;
    case 'provider':
      return false;
  }
};

/**
 * The package's route definitions, built once. Stateless (the conversation service only holds
 * the runtime), so the Express mounts below and the typed routes share them.
 */
const packageRoutes: readonly RouteDefinition<XyneCtx>[] = createWorkflowRouter<XyneCtx>(workflowRuntime, {
  authenticate: () => {
    throw Object.assign(new Error('Unauthorized'), { statusCode: 401 });
  },
});

/**
 * One package route by its key (`METHOD path`, as the package declares it), for a typed route
 * that serves it (src/api/apps/workflows). Throws at startup when an SDK bump renamed or dropped it.
 */
export const packageRoute = (key: string): RouteDefinition<XyneCtx> => {
  const route = packageRoutes.find((candidate) => `${candidate.method} ${candidate.path}` === key);
  if (!route) throw new Error(`[workflows] @xyne/workflow-sdk has no route ${key}`);
  return route;
};

/**
 * What a package route's throw answers: its own status below 500 with its message, else a logged
 * 500 `Internal error` (an exception's own text never reaches the client).
 */
export const routeFailure = (err: unknown, key: string): { status: number; body: { error: string } } => {
  const status = (err as { statusCode?: number }).statusCode ?? 500;
  const message = status < 500 && err instanceof Error ? err.message : 'Internal error';
  if (status >= 500) {
    logger.error(`[workflows] ${key} failed`, err);
  }
  return { status, body: { error: message } };
};

/**
 * The package's routes that are typed routes (api.workflowsV2, src/api/workflows-v2): served by the
 * typed router, so the Express mounts below must not register them again. A route the package adds
 * later is still mounted here, and the startup check (legacyRoutes.ts) stops it until it is typed.
 */
const TYPED_ROUTES: ReadonlySet<string> = new Set([
  'DELETE /folders/:id',
  'GET /analytics/approvals',
  'GET /analytics/conversations',
  'GET /analytics/summary',
  'GET /analytics/top-errors',
  'GET /attachments',
  'GET /capabilities',
  'GET /conversations/:id',
  'GET /credentials',
  'GET /events',
  'GET /executions',
  'GET /executions/:execId',
  'GET /executions/:execId/steps/:stepName/events',
  'GET /executions/:execId/stream',
  'GET /executions/pending-approvals',
  'GET /executions/pending-approvals/count',
  'GET /executions/pending-approvals/facets',
  'GET /folders',
  'GET /folders/:id',
  'GET /schema/credentials',
  'GET /schema/operators',
  'GET /schema/steps',
  'GET /schema/steps/:type',
  'GET /schema/triggers',
  'GET /schema/triggers/:type',
  'GET /webhooks/:workflowId',
  'GET /workflows',
  'GET /workflows/:id',
  'GET /workflows/counts',
  'GET /workflows/last-runs',
  'GET /workflows/pending',
  'POST /conversations',
  'POST /conversations/:id/end',
  'POST /credentials',
  'POST /credentials/:name/revoke',
  'POST /executions/:execId/cancel',
  'POST /executions/:execId/rerun',
  'POST /executions/:execId/resume',
  'POST /folders',
  'POST /move-batch',
  'POST /schema/:kind/:type/options',
  'POST /schema/available-context',
  'POST /uploads',
  'POST /webhooks/:workflowId',
  'POST /workflows',
  'POST /workflows/:id/activate',
  'POST /workflows/:id/approve',
  'POST /workflows/:id/deactivate',
  'POST /workflows/:id/reject',
  'POST /workflows/:id/trigger',
  'POST /workflows/validate',
  'PUT /credentials/:name',
  'PUT /folders/:id',
  'PUT /workflows/:id',
]);

const mount = (
  router: Router,
  authenticated: boolean,
  allow?: ReadonlySet<string>,
  guards: readonly express.RequestHandler[] = [],
): void => {
  for (const route of packageRoutes) {
    const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'delete';
    const key = `${route.method} ${route.path}`;

    if (needsSession(route.access) !== authenticated) continue;
    if (allow && !allow.has(key)) continue;
    if (TYPED_ROUTES.has(key)) continue;

    const middleware: express.RequestHandler[] = route.multipart
      ? [
          resolveWorkflowUploadScope,
          workflowAttachmentUpload.any(),
          express.json({ limit: '10mb' }),
        ]
      : route.rawBody
        ? [express.raw({ type: () => true, limit: '10mb' })]
        : [express.json({ limit: '10mb' })];

    router[method](route.path, ...guards, ...middleware, (req: Request, res: Response) => {
      void (async () => {
        try {
          const ctx = authenticated ? ctxFromRequest(req) : null;

          const routeRequest = buildRouteRequest(
            {
              params: req.params as Record<string, string>,
              query: req.query as Record<string, string | string[] | undefined>,
              body: req.body as unknown,
              headers: req.headers as Record<string, string | string[] | undefined>,
              files: Array.isArray(req.files) ? req.files : undefined,
            },
            route.rawBody === true,
          );

          if (ctx && ATTRIBUTE_INJECTED_ROUTES.has(key)) {
            const body = (routeRequest.body ?? {}) as Record<string, unknown>;
            body['attributes'] = { workspaceId: ctx.workspaceId, createdByUserId: ctx.userId };
            (routeRequest as { body: unknown }).body = body;
          }

          const response = await route.handler(routeRequest, ctx);
          const name = typeof req.query['name'] === 'string' ? req.query['name'] : 'download';
          await sendRouteResponse(res, response, route.path, name);
        } catch (err) {
          const failure = routeFailure(err, key);
          if (!res.headersSent) res.status(failure.status).json(failure.body);
        }
      })();
    });
  }
};

export const workflowsRouter: Router = express.Router();
mount(workflowsRouter, true);

export const workflowsPublicRouter: Router = express.Router();
mount(workflowsPublicRouter, false, PUBLIC_ALLOWED_ROUTES, [webhookLimiter]);

// The routes a bot calls (the API trigger, a wait's answer, the conversations) are typed routes
// at /api/apps/workflows (src/api/apps/workflows), served by packageRoute with the helpers above.

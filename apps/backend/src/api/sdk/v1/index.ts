/**
 * The v1 SDK router.
 *
 * A client posts an operation id and its arguments; this resolves the id through
 * `mapper.ts`, shapes the arguments through `parser.ts`, and runs the result on
 * the same code path the app's own query/mutate fallback takes.
 *
 * What a caller never sends, and never sees, is the name of the Zero operation
 * behind its request. That is the difference between this and the unversioned
 * `/api/sdk/catalog/*` surface it replaces: there, the client named the catalog
 * operation, so every catalog rename was a breaking change for every installed
 * copy of the SDK.
 *
 * The endpoint has to agree with the operation's kind. Posting a mutator to
 * `/query` is a 400 rather than a silent read, because the two endpoints are not
 * interchangeable server-side — reads go to the replica pool and writes open a
 * transaction.
 *
 * The endpoints are typed routes (`sdkApi.query`, `sdkApi.mutate`, sdk.controller.ts), served by
 * the SDK dispatcher behind the SDK API's login; this file is what they run.
 */

import type { Request, Response, Router } from 'express';
import type { Context } from '@xyne/shared';
import { db } from '@/database/client';
import type { AuthData } from '@/zero/mutators';
import type { TransitCaller } from '@/services/encryption/types';
import type { AuthenticatedUser } from '@/types/express';
import { callQuery } from '../query';
import { callMutator } from '../mutation';
import { createDirectRouter } from '../direct';
import { SdkApiError } from '../errors';
import { parseV1Args } from './parser';
import type { V1Kind, V1Target } from './types';

/**
 * The direct routes, also reachable by operation id. Built once, with the SDK router
 * (`createSdkVersionRouter`), and shared with the path-addressed mount, so an id that resolves to
 * a route runs exactly what a request to that route would, including its own steps. Not built at
 * import: each of its addresses is registered with the contract gate, which only an enabled SDK
 * API does.
 */
let directRouter: Router | undefined;

/** The SDK auth context for the session user (orgId is not on the session, so it is looked up). */
async function buildAuthContext(user: AuthenticatedUser | undefined): Promise<{ ctx: Context; authData: AuthData }> {
  if (!user) {
    throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
  }

  // Fetch orgId from orgMember table (not available on req.user)
  const orgMember = await db.orgMember.findUnique({
    where: { memberId: user.memberId },
    select: { orgId: true },
  });

  if (!orgMember) {
    throw new SdkApiError('unauthenticated', 'Organization membership not found.');
  }

  const ctx: Context = {
    userID: user.id,
    workspaceId: user.workspaceId,
    role: user.role,
    orgRole: user.orgRole,
    memberId: user.memberId,
  };

  const authData: AuthData = {
    sub: user.id,
    email: user.email,
    name: user.name,
    displayName: user.displayName ?? undefined,
    workspaceId: user.workspaceId,
    orgId: orgMember.orgId,
    role: user.role,
    orgRole: user.orgRole,
    memberId: user.memberId,
  };

  return { ctx, authData };
}

/**
 * What makes one API version differ from another: the label it reports and the
 * operation ids it resolves. Everything else — parsers, direct routes, the
 * error envelope — is shared, so a new version is a new resolver, never a copy of this file.
 */
export interface SdkVersion {
  readonly label: 'v3';
  readonly resolve: (op: string) => V1Target | undefined;
}

/** The call's name for the call log (`req.sdkCall`): the operation id and what it resolved to. */
export function operationCallName(version: SdkVersion, op: unknown): NonNullable<Request['sdkCall']> | undefined {
  if (typeof op !== 'string' || !op) return undefined;
  const target = version.resolve(op);
  return { op, kind: !target || target.kind === 'retired' ? 'unknown' : target.kind };
}

/** One operation call, as the endpoint's typed route received it. */
export interface OperationCall {
  readonly op: string;
  readonly args: unknown;
  readonly user: AuthenticatedUser | undefined;
  readonly transitCaller: TransitCaller;
}

/**
 * What an operation call answers: a query's `data`, a mutator's success (with the ids it minted),
 * or, for an id that resolves to a direct route, that route run on the caller's request, which
 * writes the answer itself.
 */
export type OperationAnswer =
  | { readonly kind: 'data'; readonly data: unknown }
  | { readonly kind: 'written'; readonly generated?: Readonly<Record<string, string>> }
  | { readonly kind: 'direct'; readonly run: (req: Request, res: Response) => Promise<void> };

/**
 * Run an operation id on its endpoint. The endpoint has to agree with the operation's kind: a
 * mutator posted to `/query` is refused, naming the right endpoint.
 */
export async function runOperation(
  version: SdkVersion,
  endpoint: Extract<V1Kind, 'query' | 'mutator'>,
  call: OperationCall,
): Promise<OperationAnswer> {
  const { ctx, authData } = await buildAuthContext(call.user);
  const { op, args } = call;

  const target = version.resolve(op);
  if (!target) {
    throw new SdkApiError('not_found', `Unknown operation "${op}" in API ${version.label}.`);
  }
  if (target.kind === 'retired') {
    throw new SdkApiError('not_found', `Operation "${op}" was retired: ${target.reason}`);
  }
  if (target.kind === 'direct') {
    // Accepted on either endpoint: an id that moved onto a route was shipped
    // as a query or a mutator, and the client still posts it there.
    const parsed = parseV1Args(op, args);
    return { kind: 'direct', run: (req, res) => runDirect(target, parsed.args as Record<string, unknown>, req, res) };
  }
  if (target.kind !== endpoint) {
    // Naming the right endpoint rather than just refusing: this is a client
    // bug, and the fix is mechanical.
    throw new SdkApiError(
      'validation_failed',
      `Operation "${op}" is a ${target.kind}; send it to /api/sdk/${version.label}/${
        target.kind === 'mutator' ? 'mutate' : target.kind
      }.`,
    );
  }

  const parsed = parseV1Args(op, args);

  if (endpoint === 'query') {
    const data = await callQuery(target.name, parsed.args, ctx);
    const result = parsed.mapResult ? parsed.mapResult(data) : data;
    return { kind: 'data', data: result ?? null };
  }

  await callMutator(target.name, parsed.args, authData, call.transitCaller);
  // `generated` carries any id this layer minted, so a caller that just created
  // a row learns its id without having had to supply one.
  return { kind: 'written', ...(parsed.generated ? { generated: parsed.generated } : {}) };
}

/**
 * Run an operation id that resolves to a direct route.
 *
 * The request is re-entered into the direct router under the route's method and
 * path, with the parsed arguments as its body, so the route's own steps and
 * response shaping apply unchanged. It is the request itself that is rewritten,
 * not a copy: the tenant scope holds this object, and route steps such as
 * `inWorkspaceRoute` mark it. Settles when the route has answered, or
 * rejects with whatever it failed with.
 */
function runDirect(
  target: Extract<V1Target, { kind: 'direct' }>,
  args: Record<string, unknown>,
  req: Request,
  res: Response,
): Promise<void> {
  const router = directRouter;
  if (!router) return Promise.reject(new SdkApiError('internal', 'The SDK API is not mounted.'));
  const path = target.path(args);
  const original = { method: req.method, url: req.url, body: req.body as unknown };
  req.method = target.method;
  req.url = path;
  req.body = args;

  return new Promise<void>((resolve, reject) => {
    res.once('finish', () => resolve());
    res.once('close', () => resolve());
    router(req, res, (err?: unknown) => {
      // Back to what the error handler should log: the request as it arrived.
      Object.assign(req, original);
      // Reaching `next` at all means the route did not answer: either it failed,
      // or nothing matched, which is a mapper bug rather than a caller's.
      reject(err ?? new SdkApiError('internal', `No direct route serves ${target.method} ${path}.`));
    });
  });
}

/**
 * One versioned surface: the SDK dispatcher (direct.ts), whose every route runs a typed route
 * (the operation endpoints, the SDK API's own routes, the Claw relay and the product routes the
 * SDK shares). Built once, when the SDK API is mounted.
 */
export function createSdkVersionRouter(_version: SdkVersion): Router {
  directRouter ??= createDirectRouter();
  return directRouter;
}

export { V1_MAPPER, v1OperationIds, resolveV1Operation } from './mapper';
export { V1_PARSERS, parseV1Args } from './parser';
export type { V1Kind, V1Target, V1Parsed, V1Parser } from './types';

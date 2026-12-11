// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
// /**
//  * The v1 SDK operation dispatch (no HTTP route serves it any more: `/api/sdk/v3/query` and
//  * `/api/sdk/v3/mutate` were removed; `sdkOperationHandler` is the handler they ran).
//  *
//  * A client posts an operation id and its arguments; this resolves the id through
//  * `mapper.ts`, shapes the arguments through `parser.ts`, and runs the result on
//  * the same code path the app's own query/mutate fallback takes.
//  *
//  * What a caller never sends, and never sees, is the name of the Zero operation
//  * behind its request. That is the difference between this and the unversioned
//  * `/api/sdk/catalog/*` surface it replaces: there, the client named the catalog
//  * operation, so every catalog rename was a breaking change for every installed
//  * copy of the SDK.
//  *
//  * The endpoint has to agree with the operation's kind. Posting a mutator to
//  * `/query` is a 400 rather than a silent read, because the two endpoints are not
//  * interchangeable server-side — reads go to the replica pool and writes open a
//  * transaction.
//  *
//  * Authentication: Cookie-based auth via authMiddleware (same as dashboard).
//  */
//
// import type { NextFunction, Request, RequestHandler, Response } from 'express';
// import { z } from 'zod';
// import type { Context } from '@xyne/shared';
// import { db } from '@/database/client';
// import { mutationEncryptionContext } from '@/middleware/decryptionMiddleware';
// import type { AuthData } from '@/zero/mutators';
// import { handle } from '../handler';
// import { callQuery } from '../query';
// import { callMutator } from '../mutation';
// import { directRouteHandlers, findDirectRoute } from '../direct';
// import { SdkApiError } from '../errors';
// import { parseV1Args } from './parser';
// import type { V1Kind, V1Target } from './types';
//
// /**
//  * Body of a v1 call.
//  *
//  * `op` is an SDK operation id such as `projects.update` — the same string the
//  * published package uses in its resource methods.
//  */
// const v1Request = z.object({
//   op: z.string().min(1),
//   args: z.unknown().optional(),
// });
//
// /**
//  * Build SDK auth context from req.user (set by authMiddleware).
//  * Fetches orgId from the database since it's not available on req.user.
//  */
// export async function buildAuthContext(req: Request): Promise<{ ctx: Context; authData: AuthData }> {
//   const user = req.user;
//   if (!user) {
//     throw new SdkApiError('unauthenticated', 'Missing authenticated principal.');
//   }
//
//   // Fetch orgId from orgMember table (not available on req.user)
//   const orgMember = await db.orgMember.findUnique({
//     where: { memberId: user.memberId },
//     select: { orgId: true },
//   });
//
//   if (!orgMember) {
//     throw new SdkApiError('unauthenticated', 'Organization membership not found.');
//   }
//
//   const ctx: Context = {
//     userID: user.id,
//     workspaceId: user.workspaceId,
//     role: user.role,
//     orgRole: user.orgRole,
//     memberId: user.memberId,
//   };
//
//   const authData: AuthData = {
//     sub: user.id,
//     email: user.email,
//     name: user.name,
//     displayName: user.displayName ?? undefined,
//     workspaceId: user.workspaceId,
//     orgId: orgMember.orgId,
//     role: user.role,
//     orgRole: user.orgRole,
//     memberId: user.memberId,
//   };
//
//   return { ctx, authData };
// }
//
// /**
//  * What makes one API version differ from another: the label it reports and the
//  * operation ids it resolves. Everything else — parsers, direct routes, the
//  * error envelope — is shared, so a new version is a new resolver plus whatever
//  * routes only it serves, never a copy of this file.
//  */
// export interface SdkVersion {
//   readonly label: 'v3';
//   readonly resolve: (op: string) => V1Target | undefined;
// }
//
// /**
//  * The handler of a version's operation endpoint (`query` or `mutate`): resolves the posted
//  * operation id and runs it. Not mounted on any route.
//  */
// export function sdkOperationHandler(version: SdkVersion, endpoint: Extract<V1Kind, 'query' | 'mutator'>): RequestHandler {
//   return handle(async (req: Request, res: Response) => {
//     const { ctx, authData } = await buildAuthContext(req);
//
//     const { op, args } = v1Request.parse(req.body);
//
//     const target = version.resolve(op);
//     req.sdkCall = {
//       op,
//       kind: !target || target.kind === 'retired' ? 'unknown' : target.kind,
//     };
//     if (!target) {
//       throw new SdkApiError('not_found', `Unknown operation "${op}" in API ${version.label}.`);
//     }
//     if (target.kind === 'retired') {
//       throw new SdkApiError('not_found', `Operation "${op}" was retired: ${target.reason}`);
//     }
//     if (target.kind === 'direct') {
//       // Accepted on either endpoint: an id that moved onto a route was shipped
//       // as a query or a mutator, and the client still posts it there.
//       const parsed = parseV1Args(op, args);
//       await runDirect(target, parsed.args as Record<string, unknown>, req, res);
//       return;
//     }
//     if (target.kind !== endpoint) {
//       // Naming the right endpoint rather than just refusing: this is a client
//       // bug, and the fix is mechanical.
//       throw new SdkApiError(
//         'validation_failed',
//         `Operation "${op}" is a ${target.kind}; send it to /api/sdk/${version.label}/${
//           target.kind === 'mutator' ? 'mutate' : target.kind
//         }.`,
//       );
//     }
//
//     const parsed = parseV1Args(op, args);
//
//     if (endpoint === 'query') {
//       const data = await callQuery(target.name, parsed.args, ctx);
//       const result = parsed.mapResult ? parsed.mapResult(data) : data;
//       res.status(200).json({ data: result ?? null });
//       return;
//     }
//
//     await callMutator(target.name, parsed.args, authData, mutationEncryptionContext(req));
//     // `generated` carries any id this layer minted, so a caller that just created
//     // a row learns its id without having had to supply one.
//     res.status(200).json({ success: true, ...(parsed.generated ? { generated: parsed.generated } : {}) });
//   });
// }
//
// /**
//  * Run an operation id that resolves to a direct route.
//  *
//  * The request is re-entered into the direct route's handler chain under the route's method
//  * and path, with the parsed arguments as its body, so the route's own middleware and
//  * response shaping apply unchanged. It is the request itself that is rewritten,
//  * not a copy: the tenant scope holds this object, and route middleware such as
//  * `inWorkspaceRoute` marks it. Settles when the route has answered, or
//  * rejects with whatever it failed with.
//  */
// function runDirect(
//   target: Extract<V1Target, { kind: 'direct' }>,
//   args: Record<string, unknown>,
//   req: Request,
//   res: Response,
// ): Promise<void> {
//   const path = target.path(args);
//   const found = findDirectRoute(target.method, path);
//   if (!found) {
//     // A mapper bug rather than a caller's.
//     return Promise.reject(new SdkApiError('internal', `No direct route serves ${target.method} ${path}.`));
//   }
//   const original = { method: req.method, url: req.url, body: req.body as unknown, params: req.params };
//   req.method = target.method;
//   req.url = path;
//   req.body = args;
//   req.params = found.params;
//
//   const handlers = directRouteHandlers(found.route);
//   return new Promise<void>((resolve, reject) => {
//     res.once('finish', () => resolve());
//     res.once('close', () => resolve());
//     const fail = (err?: unknown): void => {
//       // Back to what the error handler should log: the request as it arrived.
//       Object.assign(req, original);
//       // Falling off the end of the chain means the route did not answer.
//       reject(err ?? new SdkApiError('internal', `No direct route serves ${target.method} ${path}.`));
//     };
//     const step = (i: number): NextFunction => (err?: unknown) => {
//       if (err !== undefined && err !== null) {
//         fail(err);
//         return;
//       }
//       const handler = handlers[i];
//       if (!handler) {
//         fail();
//         return;
//       }
//       try {
//         void handler(req, res, step(i + 1));
//       } catch (error) {
//         fail(error);
//       }
//     };
//     step(0)();
//   });
// }
//
// export { V1_MAPPER, v1OperationIds, resolveV1Operation } from './mapper';
// export { V1_PARSERS, parseV1Args } from './parser';
// export type { V1Kind, V1Target, V1Parsed, V1Parser } from './types';

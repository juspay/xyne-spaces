import type { NextFunction, Request, RequestHandler, Response } from 'express';
import pathToRegexp from 'path-to-regexp';
import type { AnyRouteContract } from '@xyne/spec';
import { logger } from '@/utils/logger';

/**
 * Strict, case-sensitive routing for every typed route. The API router is built with these and
 * the gate compiles every address with the same ones, using the same path-to-regexp Express 4
 * uses (0.1.x), so the two agree on every address: `/apps/chat/postMessage/` and
 * `/apps/chat/postmessage` are not `/apps/chat/postMessage` for either of them.
 */
export const ROUTER_OPTIONS = { strict: true, caseSensitive: true } as const;

/** Where the API router is mounted; contract paths do not carry it. */
export const API_PREFIX = '/api';

/**
 * Where the internal API router is mounted: the app's root. Its contracts carry their whole path
 * (`/internal/...`, the services' cluster-only addresses, which are not under /api).
 */
export const INTERNAL_API_PREFIX = '';

/**
 * The SDK API's address: its own routes' contracts (`sdkApi`) carry paths relative to it, as do
 * the SDK API's copies of product routes (framework/api.ts mountSdkCopy).
 */
export const SDK_API_PREFIX = '/api/sdk/v3';

declare global {
  namespace Express {
    interface Request {
      /** The route contract the contract gate matched this request to; unset for untyped routes. */
      apiContract?: AnyRouteContract;
    }
  }
}

type Compiled = { contract: AnyRouteContract; regexp: RegExp };

/** Typed routes by method. HEAD is answered by the GET route, as Express does. */
const byMethod = new Map<string, Compiled[]>();
const contracts = new Map<string, AnyRouteContract>();

/**
 * Called by `route(s)` for each route it mounts, with the prefix its router is mounted at (the
 * API's `/api`, the internal API's root, or none for the Claw user routes, which carry their whole
 * path). A second contract for the same address is refused (logged).
 */
export function registerContract(contract: AnyRouteContract, prefix: string = API_PREFIX): boolean {
  const address = `${contract.method} ${prefix}${contract.path}`;
  if (contracts.has(address)) {
    logger.error('[contractGate] route already registered; the second one is not mounted', { route: address });
    return false;
  }
  contracts.set(address, contract);
  // Express's own route layer options: end of path, strict and case-sensitive per ROUTER_OPTIONS.
  const regexp = pathToRegexp(prefix + contract.path, [], {
    sensitive: ROUTER_OPTIONS.caseSensitive,
    strict: ROUTER_OPTIONS.strict,
    end: true,
  });
  const list = byMethod.get(contract.method) ?? [];
  list.push({ contract, regexp });
  byMethod.set(contract.method, list);
  return true;
}

/** The product route each copy serves (a copy at another address: framework/api.ts mountSdkCopy). */
const productRoutes = new WeakMap<AnyRouteContract, AnyRouteContract>();

/** Records that `copy` serves the product route `product` at another address. */
export function registerCopyOf(copy: AnyRouteContract, product: AnyRouteContract): void {
  productRoutes.set(copy, product);
}

/** The product route `contract` is a copy of, or undefined when it is not a copy. */
export function productRouteOf(contract: AnyRouteContract): AnyRouteContract | undefined {
  return productRoutes.get(contract);
}

/** The contracts registered so far, by method and full address . */
export function registeredContracts(): ReadonlyMap<string, AnyRouteContract> {
  return contracts;
}

/** The contract for a method and path (the path as Express routes it: no query, not decoded). */
export function findContract(method: string, path: string): AnyRouteContract | undefined {
  const lookup = method === 'HEAD' ? 'GET' : method;
  return byMethod.get(lookup)?.find(({ regexp }) => regexp.test(path))?.contract;
}

/**
 * The first middleware of the app (createApp). It finds the contract for the request's method
 * and address and puts it on `req.apiContract`; a typed route serves a request only when the
 * gate matched it to that route's contract (`route(s)`), so a typed route cannot be reached
 * past the gate. OPTIONS (CORS preflight) passes straight through to the cors middleware.
 *
 * Every /api address must be a typed route: a request no contract covers gets 404 here, before
 * any route, so an Express route under /api can never be served.
 */
export function contractGate(): RequestHandler {
  return function contractGateMiddleware(req: Request, res: Response, next: NextFunction): void {
    req.apiContract = undefined;
    if (req.method === 'OPTIONS') {
      next();
      return;
    }
    req.apiContract = findContract(req.method, req.path);
    // Any case: Express mounts are case-insensitive, so /API/... still reaches the /api mounts.
    const path = req.path.toLowerCase();
    if (!req.apiContract && (path === API_PREFIX || path.startsWith(`${API_PREFIX}/`))) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    next();
  };
}

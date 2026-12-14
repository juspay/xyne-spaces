/**
 * The v3 SDK router: v2's surface for clients that speak transit encryption.
 *
 * Operation ids, direct routes and the Claw product API are v2's. What v3 adds is the
 * client-encryption contract:
 *
 *   - responses are transit-encrypted for the caller's registered key, and the client
 *     decrypts them (the global response encryptor; nothing route-local);
 *   - a mutator with a manifest rule is sent with its rule's fields encrypted, and is
 *     transformed by the encryption service before it runs (see `../mutation.ts` and the
 *     request-body decrypt, which leaves those args as sent);
 *   - GET /encryption-rules       operation id → ruled Zero mutator, so the client can find
 *                                 an operation's rule in its decrypted manifest (a typed route,
 *                                 `sdkApi.encryptionRules`);
 *   - /transit/*, /encryption-manifest
 *                                 key registration and the manifest, as the dashboard has them
 *                                 under /api, behind the SDK API's login (direct routes, see
 *                                 `../direct.ts`).
 *
 * v1 and v2 predate this and answer 503 (see `../retired.ts`); @xyne/spaces-sdk 0.3.0 and
 * later call v3.
 */

import type { Router } from 'express';
import { resolveV3Operation } from '../operations';
import { createSdkVersionRouter, type SdkVersion } from '../v1';

/** API v3: what its operation endpoints resolve ids with (sdk.controller.ts). */
export const V3: SdkVersion = { label: 'v3', resolve: resolveV3Operation };

/**
 * The authenticated v3 surface — see `../index.ts`. No Claw run routes: a run starts only with the
 * user's device approval, which an SDK caller can't give. The Claw relay (`sdkApi.clawApi`) still
 * serves Claw's allowlisted product API.
 */
export function createSdkV3Router(): Router {
  return createSdkVersionRouter(V3);
}

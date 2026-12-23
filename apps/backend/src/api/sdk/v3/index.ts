/**
 * The v3 SDK router: v2's surface for clients that speak transit encryption.
 *
 * Operation ids and direct routes are v2's (`../catalog/`). What v3 adds is the client-encryption contract:
 *
 *   - responses are transit-encrypted for the caller's registered key, and the client
 *     decrypts them (the global response encryptor; nothing route-local);
 *   - a mutator with a manifest rule is sent with its rule's fields encrypted, and is
 *     transformed by the encryption service before it runs (see `../mutation.ts`);
 *   - every other request is sent with the fields its route's manifest rule encrypts, and is
 *     transformed by the encryption service before its handler runs, as the dashboard's are;
 *   - GET /encryption-rules       operation id → ruled Zero mutator, and SDK address → the
 *                                 manifest rule its request follows, so the client can find
 *                                 both in its decrypted manifest (`sdkApi.encryptionRules`);
 *   - /transit/*, /encryption-manifest
 *                                 key registration (with the emailed code, when the encryption
 *                                 service asks for it) and the manifest, as the dashboard has
 *                                 them under /api, behind the SDK API's login (`../direct.ts`).
 *
 * v1 and v2 predate this and answer 503 (see `../retired.ts`); @xyne/spaces-sdk 0.3.0 and
 * later call v3.
 */

import { resolveOperation } from '../catalog/mapper';
import type { SdkVersion } from '../catalog/run';

/**
 * API v3: what its operation endpoints resolve ids with (sdk.controller.ts). v3 serves the
 * catalog's map as it is; a later version that changes what an id means resolves that id with
 * its own target first.
 */
export const V3: SdkVersion = { label: 'v3', resolve: resolveOperation };

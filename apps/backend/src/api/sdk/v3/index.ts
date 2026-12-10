// DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
export {};
// /**
//  * The v3 SDK surface: v2's surface for clients that speak transit encryption. No HTTP route
//  * serves it any more (the /api/sdk routes were removed); what follows is what v3 defined.
//  *
//  * Operation ids, direct routes and the Claw product API are v2's. What v3 adds is the
//  * client-encryption contract:
//  *
//  *   - responses are transit-encrypted for the caller's registered key, and the client
//  *     decrypts them (the global response encryptor; nothing route-local);
//  *   - a mutator with a manifest rule is sent with its rule's fields encrypted, and is
//  *     transformed by the encryption service before it runs (see `../mutation.ts` and the
//  *     request-body decrypt, which leaves those args as sent);
//  *   - GET /encryption-rules       operation id → ruled Zero mutator, so the client can find
//  *                                 an operation's rule in its decrypted manifest;
//  *   - /transit/*, /encryption-manifest
//  *                                 key registration and the manifest, as the dashboard has them
//  *                                 under /api, behind the SDK API's login (direct routes, see
//  *                                 `../direct.ts`).
//  *
//  * v1 and v2 predate this and answer 503 (see `../retired.ts`); @xyne/spaces-sdk 0.3.0 and
//  * later call v3.
//  */
//
// import { encryptionRules, type EncryptionRulesResponse } from '../encryption-rules';
// import { resolveV3Operation, v3OperationIds } from '../operations';
// import type { SdkVersion } from '../v1';
//
// /**
//  * The v3 surface: v1's operation ids resolved through v3's resolver. Its operation endpoints
//  * ran `sdkOperationHandler(SDK_V3, ...)`; no HTTP route serves them any more. No Claw run
//  * routes: a run starts only with the user's device approval, which an SDK caller can't give.
//  * Claw's allowlisted product API is `relayClawRequest` (`../claw/proxy.ts`).
//  */
// export const SDK_V3: SdkVersion = { label: 'v3', resolve: resolveV3Operation };
//
// /** v3's encryption rules (formerly `GET /api/sdk/v3/encryption-rules`). */
// export function v3EncryptionRules(): EncryptionRulesResponse {
//   return encryptionRules(v3OperationIds, resolveV3Operation);
// }

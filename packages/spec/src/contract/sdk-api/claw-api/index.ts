// DISABLED: Claw (and radar and connectors, which Claw powers) comes in SDK 0.5.0; kept for reference. Re-enable by uncommenting.
export {};
// import { route } from '../../../core/api-route.js';
// import { z } from 'zod';
//
// // `/claw/api/...`: Claw's product API (claw-auth's `/claw/api/v1/...`), relayed as the caller's
// // own session. claw-auth owns these routes, their bodies and their answers, and authorizes every
// // call; the SDK API decides only which of them exist (api/sdk/claw/allowlist.ts, deny by default).
// // So each contract here is an address: one per method and number of path segments, up to
// // MAX_SEGMENTS (the SDK's deepest Claw path has 6). The body and the query string are passed
// // through unread, and the answer is relayed as claw-auth sends it (a stream answer).
//
// /** The path segments after `/claw/api`, one param each. */
// const s1 = z.object({ s1: z.string() });
// const s2 = s1.extend({ s2: z.string() });
// const s3 = s2.extend({ s3: z.string() });
// const s4 = s3.extend({ s4: z.string() });
// const s5 = s4.extend({ s5: z.string() });
// const s6 = s5.extend({ s6: z.string() });
// const s7 = s6.extend({ s7: z.string() });
//
// /** The most path segments a relayed Claw call may have after `/claw/api`. */
// export const MAX_CLAW_API_SEGMENTS = 7;
//
// /** One method's addresses, by number of segments. */
// function relayed<M extends 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>(method: M) {
//   const answer = { response: z.never(), stream: true } as const;
//   return route('', {
//     d1: { method, path: '/:s1', params: s1, ...answer },
//     d2: { method, path: '/:s1/:s2', params: s2, ...answer },
//     d3: { method, path: '/:s1/:s2/:s3', params: s3, ...answer },
//     d4: { method, path: '/:s1/:s2/:s3/:s4', params: s4, ...answer },
//     d5: { method, path: '/:s1/:s2/:s3/:s4/:s5', params: s5, ...answer },
//     d6: { method, path: '/:s1/:s2/:s3/:s4/:s5/:s6', params: s6, ...answer },
//     d7: { method, path: '/:s1/:s2/:s3/:s4/:s5/:s6/:s7', params: s7, ...answer },
//   });
// }
//
// /** `/claw/api`: Claw's product API, relayed. */
// export const clawApi = route('/claw/api', {
//   get: relayed('GET'),
//   post: relayed('POST'),
//   put: relayed('PUT'),
//   patch: relayed('PATCH'),
//   delete: relayed('DELETE'),
// });

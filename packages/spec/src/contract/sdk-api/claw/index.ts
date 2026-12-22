// DISABLED: Claw (and radar and connectors, which Claw powers) comes in SDK 0.5.0; kept for reference. Re-enable by uncommenting.
export {};
// import { route } from '../../../core/api-route.js';
// import { z } from 'zod';
//
// /** `/claw`: the Claw agents the caller can run, and a run's status. */
// export const claw = route('/claw', {
//   /** The agents the caller can see, scoped to the caller's org and workspace (claw-auth's roster). */
//   agents: {
//     method: 'GET',
//     path: '/agents',
//     response: z.array(z.record(z.string(), z.unknown())),
//   },
//   /** A run started by the caller (404 for anyone else's). */
//   run: {
//     method: 'GET',
//     path: '/runs/:sessionId',
//     params: z.object({ sessionId: z.string().min(1) }),
//     response: z.record(z.string(), z.unknown()),
//   },
// });

// DISABLED: Claw (and radar and connectors, which Claw powers) comes in SDK 0.5.0; kept for reference. Re-enable by uncommenting.
export {};
// import { route } from '../../../core/api-route.js';
// import { z } from 'zod';
//
// const threads = z.object({ threads: z.array(z.record(z.string(), z.unknown())) });
// const rule = z.object({ rule: z.record(z.string(), z.unknown()) });
// const itemParams = z.object({ itemId: z.string().min(1) });
// const ruleParams = z.object({ ruleId: z.string().min(1) });
// /** A rule's conditions; checked by the radar router's own cleaner (cleanConditions). */
// const ruleBody = z.object({ conditions: z.unknown().optional() });
//
// /**
//  * `/radar`: the caller's radar feeds, manual item actions and rules (radarFeedService,
//  * radarManualActions, radarRuleStore; the product reads radar through Zero).
//  */
// export const radar = route('/radar', {
//   pendingMe: { method: 'GET', path: '/feed/pending-me', response: threads },
//   waitingOn: { method: 'GET', path: '/feed/waiting-on', response: threads },
//   /** Paged when `page` is given (the page object), the whole feed otherwise (`{ threads }`). */
//   pendingOthers: {
//     method: 'GET',
//     path: '/feed/pending-others',
//     query: z.object({ page: z.unknown().optional(), limit: z.unknown().optional() }).passthrough(),
//     response: z.record(z.string(), z.unknown()),
//   },
//   resolve: { method: 'POST', path: '/items/:itemId/resolve', params: itemParams, response: z.record(z.string(), z.unknown()) },
//   dismiss: { method: 'POST', path: '/items/:itemId/dismiss', params: itemParams, response: z.record(z.string(), z.unknown()) },
//   rules: { method: 'GET', path: '/rules', response: z.object({ rules: z.array(z.record(z.string(), z.unknown())) }) },
//   createRule: { method: 'POST', path: '/rules', body: ruleBody, response: rule },
//   updateRule: { method: 'PATCH', path: '/rules/:ruleId', params: ruleParams, body: ruleBody, response: rule },
//   deleteRule: { method: 'DELETE', path: '/rules/:ruleId', params: ruleParams, response: z.object({ id: z.string() }) },
// });

// DISABLED: Claw (and radar and connectors, which Claw powers) comes in SDK 0.5.0; kept for reference. Re-enable by uncommenting.
export {};
// import { route } from '../../../core/api-route.js';
// import { z } from 'zod';
//
// /** A connector's `McpServer.type`, as it appears in `/connectors/:type/...`; its form is checked by the controller. */
// const connectorParams = z.object({ type: z.string().min(1) });
//
// /** `/connectors`: the caller's MCP connectors (claw-auth), their tools, a tool call, and a connect. */
// export const connectors = route('/connectors', {
//   list: {
//     method: 'GET',
//     path: '',
//     response: z.object({ connectors: z.array(z.record(z.string(), z.unknown())) }),
//   },
//   /** The tools a connector exposes, as the caller's connection sees them. */
//   tools: {
//     method: 'GET',
//     path: '/:type/tools',
//     params: connectorParams,
//     response: z.object({ tools: z.array(z.record(z.string(), z.unknown())) }),
//   },
//   /** One read-only tool call on the caller's connection. */
//   call: {
//     method: 'POST',
//     path: '/:type/call',
//     params: connectorParams,
//     body: z
//       .object({
//         tool: z.string().min(1).max(200),
//         args: z.record(z.string(), z.unknown()).optional(),
//       })
//       .strict(),
//     response: z.object({ content: z.string() }),
//   },
//   /** Starts connecting the connector: an OAuth consent URL, or the dashboard page for a credential form. */
//   connect: {
//     method: 'POST',
//     path: '/:type/connect',
//     params: connectorParams,
//     body: z.object({ returnTo: z.string().url().max(2048).optional() }).strict(),
//     response: z.record(z.string(), z.unknown()),
//   },
// });

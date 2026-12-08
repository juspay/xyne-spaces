import { unreadableString } from '../../enc-contracts/unreadable-string.js';
import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// Dynamic dashboards (dashboard login): data sources and query execution (/dashboard), and the
// dashboards themselves with their participants and tiles (/dashboards). The bodies are checked by
// the controller with its own schemas (its 400 is `ValidationError` with the field errors), so they
// are declared loosely here. The AI chat (POST /dashboard/ai/create) streams and stays untyped.

const body = z.record(z.string(), z.unknown());
const dateish = z.union([z.date(), z.string()]);

// Dashboard rows send epoch-ms timestamps.
const dashboardRow = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  // Sealed (Claw's set-meta stores it under the workspace key): opened for the caller.
  description: unreadableString().optional(),
  createdBy: z.string(),
  visibility: z.string(),
  config: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
const participantRow = z.object({ id: z.string(), dashboardId: z.string(), userId: z.string(), role: z.string(), joinedAt: z.number(), updatedAt: z.number() });
/** A tile's query. */
const tileQuery = z.object({
  id: z.string(),
  title: z.string().optional(),
  queryType: z.string(),
  queryJson: z.unknown(),
  visualType: z.string().optional(),
  position: z.string(),
  config: z.string(),
  createdBy: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
/** Where a tile's query sits on a dashboard. */
const tileMapping = z.object({ id: z.string(), dashboardId: z.string(), queryId: z.string(), sequence: z.number(), createdAt: z.number(), updatedAt: z.number() });
const dataSourceRow = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  sourceType: z.string(),
  healthStatus: z.string(),
  ingestionStatus: z.string(),
  createdBy: z.string(),
  createdAt: dateish,
  updatedAt: dateish,
});

/** `/dashboards`: `/components/:queryId` and `/with-components` before `/:id`, as before. */
export const dashboards = route('/dashboards', {
  updateComponent: { method: 'PATCH', path: '/components/:queryId', params: z.object({ queryId: z.string().min(1) }), body, response: z.object({ query: tileQuery }) },
  deleteComponent: { method: 'DELETE', path: '/components/:queryId', params: z.object({ queryId: z.string().min(1) }), response: z.object({ success: z.boolean() }) },
  list: { method: 'GET', path: '', query: z.object({ scope: z.string().optional(), limit: z.string().optional(), offset: z.string().optional() }), response: z.object({ dashboards: z.array(dashboardRow), total: z.number(), hasMore: z.boolean() }) },
  create: { method: 'POST', path: '', body, response: z.object({ dashboard: dashboardRow }) },
  createWithComponents: { method: 'POST', path: '/with-components', body, response: z.object({ dashboard: dashboardRow }) },
  get: { method: 'GET', path: '/:id', params: z.object({ id: z.string().min(1) }), query: z.object({ queryType: z.string().optional() }), response: z.object({ dashboard: dashboardRow, participants: z.array(participantRow), tiles: z.array(z.object({ mapping: tileMapping, query: tileQuery })) }) },
  update: { method: 'PATCH', path: '/:id', params: z.object({ id: z.string().min(1) }), body, response: z.object({ dashboard: dashboardRow }) },
  remove: { method: 'DELETE', path: '/:id', params: z.object({ id: z.string().min(1) }), response: z.object({ success: z.boolean() }) },
  participants: { method: 'GET', path: '/:id/participants', params: z.object({ id: z.string().min(1) }), response: z.object({ participants: z.array(participantRow) }) },
  addParticipants: { method: 'POST', path: '/:id/participants', params: z.object({ id: z.string().min(1) }), body, response: z.object({ participants: z.array(participantRow) }) },
  updateParticipantRole: { method: 'PATCH', path: '/:id/participants/:userId', params: z.object({ id: z.string().min(1), userId: z.string().min(1) }), body, response: z.object({ participant: participantRow }) },
  removeParticipant: { method: 'DELETE', path: '/:id/participants/:userId', params: z.object({ id: z.string().min(1), userId: z.string().min(1) }), response: z.object({ success: z.boolean() }) },
  createComponent: { method: 'POST', path: '/:id/components', params: z.object({ id: z.string().min(1) }), body, response: z.object({ query: tileQuery, mapping: tileMapping }) },
  updatePositions: { method: 'PATCH', path: '/:id/components/positions', params: z.object({ id: z.string().min(1) }), body, response: z.object({ success: z.boolean() }) },
});

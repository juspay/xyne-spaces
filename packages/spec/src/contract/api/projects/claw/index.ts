import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { clawPage, dateish } from '../../claw-query.js';

// ── Projects for Claw (/projects/claw), app login: reads only, nothing sealed ──

/** `/projects/claw`. Key order is the mount order: the literal paths before `/:projectId/...`. */
export const claw = route('/claw', {
  /** The caller's projects, `search` matching the name or the code (case-insensitive), newest `orderBy` first. */
  list: {
    method: 'GET',
    path: '',
    query: z.object({
      search: z.string().trim().optional(),
      orderBy: z.enum(['updatedAt', 'createdAt']).default('updatedAt'),
      ...clawPage(200, 100),
    }),
    response: z.object({
      projects: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          code: z.string(),
          description: z.string().nullable(),
          createdAt: dateish,
          updatedAt: dateish.nullable(),
        }),
      ),
    }),
  },
  /** A project's team: the people in its channels (at most 500, by name). */
  members: {
    method: 'GET',
    path: '/:projectId/members',
    params: z.object({ projectId: z.string().min(1) }),
    response: z.object({
      channelCount: z.number(),
      members: z.array(z.object({ id: z.string(), name: z.string(), email: z.string() })),
      /** More than 500 people. */
      truncated: z.boolean(),
    }),
  },
});

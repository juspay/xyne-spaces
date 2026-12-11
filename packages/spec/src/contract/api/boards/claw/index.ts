import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { clawPage, dateish } from '../../claw-query.js';

// ── Boards for Claw (/boards/claw), app login: reads only, nothing sealed ──

/** `/boards/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /** The caller's boards, `search` matching the name (case-insensitive), most recently updated first, with their project's name. */
  list: {
    method: 'GET',
    path: '',
    query: z.object({
      search: z.string().trim().optional(),
      projectId: z.string().trim().optional(),
      ...clawPage(200, 100),
    }),
    response: z.object({
      boards: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          description: z.string().nullable(),
          projectId: z.string(),
          /** Null when the caller cannot see the project. */
          projectName: z.string().nullable(),
          createdAt: dateish,
          updatedAt: dateish.nullable(),
        }),
      ),
    }),
  },
});

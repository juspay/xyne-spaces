import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { claw } from './claw/index.js';

const dateish = z.union([z.date(), z.string()]);

// Creating a board (dashboard login).
const nonBlank = (message: string) => z.string().refine((value) => value.trim() !== '', message);

/** `/boards`: creating a board, and Claw's reads (`/claw`). Key order is the mount order. */
export const boards = route('/boards', {
  claw,
  create: {
    method: 'POST',
    path: '',
    body: z.object({
      name: nonBlank('Board name is required'),
      description: z.string().optional(),
      projectId: nonBlank('Project ID is required'),
      stages: z
        .array(
          z
            .object({
              name: nonBlank('All stages must have a name'),
              /** Optional; when given, a positive number. */
              eta: z.number().positive('If provided, ETA must be a valid positive number').optional(),
              sequenceNumber: z.number().positive('All stages must have a valid sequence number'),
            })
            .passthrough(),
        )
        .optional(),
      boardType: z.string().optional(),
      metadata: z.unknown().optional(),
      /** Required for a FLOW board (checked against FlowPlanSchema by the controller). */
      flowPlan: z.unknown().optional(),
    }),
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      board: z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().nullable(),
        boardType: z.string(),
        projectId: z.string(),
        createdBy: z.string(),
        createdAt: dateish,
        metadata: z.unknown(),
        flowPlan: z.string().nullable(),
        stages: z
          .array(
            z.object({
              id: z.string(),
              name: z.string(),
              eta: z.number().nullable(),
              sequenceNumber: z.number(),
              prStatuses: z.array(z.unknown()),
              createdAt: dateish,
            }),
          )
          .optional(),
      }),
    }),
  },
});

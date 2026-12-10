import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { claw } from './claw/index.js';

const dateish = z.union([z.date(), z.string()]);

/** `/projects`: creating a project, and Claw's reads (`/claw`). Key order is the mount order. */
export const projects = route('/projects', {
  claw,
  // Creating a project (dashboard login). The code is sanitised, then must be 2+ uppercase letters/numbers.
  create: {
    method: 'POST',
    path: '',
    body: z.object({
      name: z.string().refine((value) => value.trim() !== '', 'Project name is required'),
      description: z.string().optional(),
      code: z.string({ message: 'Project code is required' }),
    }),
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      project: z.object({
        id: z.string(),
        name: z.string(),
        description: z.string().nullable(),
        createdBy: z.string(),
        createdAt: dateish,
        updatedAt: dateish.nullable(),
      }),
    }),
  },
});

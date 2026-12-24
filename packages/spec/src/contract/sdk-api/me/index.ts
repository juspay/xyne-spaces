import { z } from 'zod';

/** `GET /me`: who the caller is, from the session the SDK API's login verified. */
export const me = {
  method: 'GET',
  path: '/me',
  response: z.object({
    id: z.string(),
    email: z.string().nullable(),
    name: z.string().nullable(),
    displayName: z.string().nullable(),
    workspaceId: z.string(),
    orgId: z.string(),
    memberId: z.string(),
    role: z.string().optional(),
    orgRole: z.string().optional(),
  }),
} as const;

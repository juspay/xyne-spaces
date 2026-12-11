import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { claw } from './claw/index.js';

// The activity log (dashboard login): idle / active / action events from the browser.

/** The activity payload (moved from the backend's validators/activityValidator.ts). */
export const activityPayloadSchema = z.object({
  timestamp: z.string().refine((val) => !isNaN(Date.parse(val)), { message: 'Invalid timestamp format' }),
  userId: z.string().min(1).max(100),
  userEmail: z.string().email({ message: 'Invalid email format' }).max(255).optional(),
  sessionId: z.string().min(1).max(100).optional(),
  event: z.enum(['onIdle', 'onActive', 'onAction']),
  status: z.enum(['idle', 'active']),
  page: z
    .string()
    .max(500)
    .refine((val) => !/[<>"'&\r\n]/.test(val), { message: 'Page URL contains invalid characters' }),
  activeDurationSec: z.number().min(0).optional(),
  pageDurationSec: z.number().min(0).optional(),
  previousPage: z.string().max(500).optional(),
  idleTimeSec: z.number().min(0).optional(),
  platform: z.string().max(200).optional(),
  triggerEvent: z.string().max(100).optional(),
});

/** `/activity`: the activity log. Key order is the mount order. */
export const activity = route('/activity', {
  claw,
  log: { method: 'POST', path: '/log', body: activityPayloadSchema, response: z.object({ success: z.literal(true) }) },
  workspaceCounts: { method: 'GET', path: '/workspace-counts', response: z.object({ counts: z.array(z.object({ workspaceId: z.string(), userId: z.string(), count: z.number() })) }) },
});

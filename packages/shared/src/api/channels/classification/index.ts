import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';
import { TicketPriority } from '../../../zero/types.js';

// ─── A desk's AI classification (/channels/:channelId/...): dashboard login. ────────────
// Category and priority previews, per-ticket corrections, and the AI re-trigger. A channel
// member may preview and correct; saving priority config and re-triggering are the desk
// owner's (or the channel creator's). A broken body answers 400 `{ error }`, as before.

const channelId = z.object({ channelId: z.string().min(1) });
const ticketParams = z.object({ channelId: z.string().min(1), ticketId: z.string().min(1) });

const previewBody = z.object({
  emailSubject: z.string({ message: 'emailSubject and emailBody are required' }).min(1, 'emailSubject and emailBody are required'),
  emailBody: z.string({ message: 'emailSubject and emailBody are required' }).min(1, 'emailSubject and emailBody are required'),
});

const priority = z.nativeEnum(TicketPriority);

/** `/channels/:channelId/classification`: the AI category. Key order is the mount order. */
export const classification = route('/:channelId/classification', {
  /** Classifies a sample email with the desk's config, enabled or not, and the group it maps to. */
  preview: {
    method: 'POST',
    path: '/preview',
    params: channelId,
    body: previewBody,
    response: z.looseObject({
      category: z.string(),
      subCategory: z.string().nullable(),
      rawOutput: z.record(z.string(), z.unknown()),
      resolvedGroupId: z.string().nullable(),
    }),
  },
  /** The AI categories on the desk's tickets: the AI Category filter's options. */
  aiCategories: {
    method: 'GET',
    path: '/ai-categories',
    params: channelId,
    response: z.object({ categories: z.array(z.string()) }),
  },
  /** Edits one field the AI already wrote on a ticket. */
  patchRawField: {
    method: 'PATCH',
    path: '/tickets/:ticketId/raw-field',
    params: ticketParams,
    body: z.object({
      fieldName: z.string({ message: 'fieldName and fieldValue are required' }).min(1, 'fieldName and fieldValue are required'),
      fieldValue: z.string({ message: 'fieldName and fieldValue are required' }),
    }),
    response: z.object({ success: z.literal(true) }),
  },
  /** Sets a ticket's category by hand and re-resolves its group. */
  overrideValues: {
    method: 'PUT',
    path: '/tickets/:ticketId/override-values',
    params: ticketParams,
    body: z.object({
      category: z.string({ message: 'category is required' }).min(1, 'category is required'),
      subCategory: z.string().nullable().optional(),
    }),
    response: z.object({ success: z.literal(true), resolvedGroupId: z.string().nullable() }),
  },
});

/** `/channels/:channelId/priority-classification`: the AI priority. Key order is the mount order. */
export const priorityClassification = route('/:channelId/priority-classification', {
  preview: {
    method: 'POST',
    path: '/preview',
    params: channelId,
    body: previewBody,
    response: z.object({ priority, confidence: z.number(), reasoning: z.string() }),
  },
  /** Desk owner or channel creator only. */
  updateConfig: {
    method: 'PUT',
    path: '/config',
    params: channelId,
    body: z.object({
      enabled: z.boolean(),
      priorityClassificationPrompt: z.string().nullable().optional(),
      priorityClassificationThreshold: z.number().optional(),
    }),
    response: z.object({ success: z.literal(true) }),
  },
});

const aiFeatures = z.object({ classification: z.boolean(), priority: z.boolean(), autoDraft: z.boolean() });

/** `/channels/:channelId/ai-retrigger`: re-runs the desk's AI on recent tickets missing its output. */
export const aiRetrigger = route('/:channelId/ai-retrigger', {
  status: {
    method: 'GET',
    path: '/status',
    params: channelId,
    response: z.object({ cooldownActive: z.boolean() }),
  },
  /**
   * Desk owner or channel creator only. 429 while the cooldown or another run holds the desk;
   * 400 when none of the asked-for features is on.
   */
  run: {
    method: 'POST',
    path: '',
    params: channelId,
    body: z.object({ features: aiFeatures.partial().optional() }),
    response: z.object({
      success: z.literal(true),
      enqueued: z.object({ classify: z.number(), priority: z.number(), draft: z.number() }),
      ticketsScanned: z.number(),
      estimatedMinutes: z.number(),
      cooldownSeconds: z.number(),
      features: aiFeatures,
    }),
  },
});

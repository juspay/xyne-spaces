import { z } from 'zod';
import { CallStatus, CallType, RecurringCallSeriesStatus } from '@xyne/shared';

// The call routes' bodies are their contracts (@xyne/shared, api.calls). Left here: the multipart
// whiteboard upload and the calls admin panel's schemas (callAdminController).

const requiredTrimmedString = (message: string) =>
  z.preprocess(
    (value) => (typeof value === 'string' ? value.trim() : value),
    z.string().min(1, message),
  );

const optionalTrimmedString = z.preprocess(
  (value) => {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  },
  z.string().optional(),
);

const optionalIntegerAtLeast = (minimum: number) =>
  z.preprocess(
    (value) => {
      const parsed = Number.parseInt(String(value ?? ''), 10);
      return Number.isFinite(parsed) && parsed >= minimum ? parsed : undefined;
    },
    z.number().int().optional(),
  );

const WhiteboardFileSchema = z
  .custom<Express.Multer.File>(
    (value): value is Express.Multer.File => {
      if (!value || typeof value !== 'object') return false;
      const file = value as Partial<Express.Multer.File>;
      return typeof file.path === 'string' && file.path.trim().length > 0;
    },
    { message: 'Whiteboard image is required' },
  )
  .refine((file) => file.mimetype === 'image/png', 'Whiteboard image must be a PNG');

export const SaveWhiteboardAttachmentSchema = z
  .object({
    userId: requiredTrimmedString('Unauthorized'),
    requestWorkspaceId: optionalTrimmedString,
    callId: requiredTrimmedString('Call ID is required'),
    file: WhiteboardFileSchema,
    body: z
      .object({
        pageId: optionalTrimmedString,
        pageLabel: optionalTrimmedString,
        pageOrder: optionalIntegerAtLeast(0),
        width: optionalIntegerAtLeast(1),
        height: optionalIntegerAtLeast(1),
      })
      .passthrough(),
  })
  .transform(({ body, ...data }) => ({
    ...data,
    pageId: body.pageId,
    pageLabel: body.pageLabel,
    pageOrder: body.pageOrder,
    width: body.width,
    height: body.height,
  }));

export type SaveWhiteboardAttachmentInput = z.infer<typeof SaveWhiteboardAttachmentSchema>;

// ── Calls admin panel ──────────────────────────────────────────────────────

/** Comma-separated query value (`?status=ACTIVE,IN_PROGRESS`) → array; blank → undefined. */
const csvQueryList = <T extends z.ZodTypeAny>(item: T) =>
  z.preprocess(
    (value) => {
      if (typeof value !== 'string') return undefined;
      const items = value.split(',').map((part) => part.trim()).filter(Boolean);
      return items.length > 0 ? items : undefined;
    },
    z.array(item).optional(),
  );

const adminListPaging = {
  // `all` needs SCRIBE:ADMIN; `mine` is calls the caller created or participates in.
  scope: z.enum(['mine', 'all']).default('mine'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: optionalTrimmedString,
  search: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined),
    z.string().max(200).optional(),
  ),
};

export const CallAdminListCallsQuerySchema = z.object({
  ...adminListPaging,
  status: csvQueryList(z.nativeEnum(CallStatus)),
  type: csvQueryList(z.nativeEnum(CallType)),
  summaryStatus: csvQueryList(z.enum(['pending', 'ready', 'failed'])),
  hasTranscript: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

export const CallAdminListSeriesQuerySchema = z.object({
  ...adminListPaging,
  status: csvQueryList(z.nativeEnum(RecurringCallSeriesStatus)),
});

export const CallAdminChangeOwnerSchema = z.object({
  newOwnerUserId: z.string().trim().min(1, 'newOwnerUserId is required'),
  // Also move the series organizer and every future SCHEDULED instance.
  applyToSeries: z.boolean().optional().default(false),
});

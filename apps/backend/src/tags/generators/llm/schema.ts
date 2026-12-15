import { z } from 'zod';
import { GeneratedTagSchema } from '../../schema.js';

// Models sometimes answer `"reason": null`; that is a missing reason, not a bad reply.
export const LlmRawOutputSchema = z.object({
  tags: z.array(
    GeneratedTagSchema.extend({ reason: z.string().nullish().transform((r) => r ?? undefined) }),
  ),
});

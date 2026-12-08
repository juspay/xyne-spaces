import { z } from 'zod';
import { CategoryConfigSchema, TagsConfigShapeSchema } from '@xyne/shared';
import {
  CreateTagBodySchema,
  CreateTagsConfigBodySchema,
  DeleteTagBodySchema,
  SetManualTagsBodySchema,
  TagMethodSchema,
  UpdateTagBodySchema,
  UpdateTagsConfigBodySchema,
} from '@xyne/spec';

// CategoryConfigSchema and TagsConfigShapeSchema live in @xyne/shared (tags/index.ts), so the
// typed route for a channel's tags config validates its body with them.
export { CategoryConfigSchema, TagsConfigShapeSchema };

// The request bodies of the tag routes are their contracts' (packages/spec/src/contract/api/tags).
export {
  CreateTagBodySchema,
  CreateTagsConfigBodySchema,
  DeleteTagBodySchema,
  SetManualTagsBodySchema,
  TagMethodSchema,
  UpdateTagBodySchema,
  UpdateTagsConfigBodySchema,
};

export const GeneratedTagSchema = z.object({
  category: z.string().min(1),
  tag: z.string().min(1),
  reason: z.string().optional(),
});

export const TagGenerationJobDataSchema = z.object({
  jobId: z.string().min(1),
  sourceId: z.string().min(1),
  sourceType: z.string().min(1),
  workspaceId: z.string().min(1),
  configKey: z.string().min(1),
});

export const PersistedTagSchema = z.object({
  tagCategory: z.string().min(1),
  tag: z.string().min(1),
  method: TagMethodSchema,
  reason: z.string().nullable().optional(),
});

export const TagGenerationResultSchema = z.object({
  jobId: z.string().min(1),
  sourceId: z.string().min(1),
  sourceType: z.string().min(1),
  tags: z.array(PersistedTagSchema),
});

export const TagGenerationErrorSchema = z.object({
  jobId: z.string().min(1),
  sourceId: z.string().min(1),
  sourceType: z.string().min(1),
  error: z.string(),
});

export const ConfirmTagBodySchema = z.object({
  tagId: z.string().min(1),
});

export type CreateTagsConfigBody = z.infer<typeof CreateTagsConfigBodySchema>;
export type UpdateTagsConfigBody = z.infer<typeof UpdateTagsConfigBodySchema>;
export type CreateTagBody = z.infer<typeof CreateTagBodySchema>;
export type UpdateTagBody = z.infer<typeof UpdateTagBodySchema>;
export type DeleteTagBody = z.infer<typeof DeleteTagBodySchema>;
export type ConfirmTagBody = z.infer<typeof ConfirmTagBodySchema>;
export type SetManualTagsBody = z.infer<typeof SetManualTagsBodySchema>;

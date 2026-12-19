import type { UnreadableString } from '@xyne/spec';
import type { z } from 'zod';
import type {
  CategoryConfigSchema,
  GeneratedTagSchema,
  PersistedTagSchema,
  TagGenerationErrorSchema,
  TagGenerationJobDataSchema,
  TagGenerationResultSchema,
  TagsConfigShapeSchema,
} from './schema';

/** A source's context for the generators: a box when it holds sealed text (a desk email thread). */
export type ContextBuilderFn = (sourceId: string, sourceType: string) => Promise<string | UnreadableString>;

export type CategoryConfig = z.infer<typeof CategoryConfigSchema>;

export type TagsConfigShape = z.infer<typeof TagsConfigShapeSchema>;

/** A generated tag. Its reason is plain text the backend wrote (Jev) or sealed (the LLM generator). */
export type GeneratedTag = Omit<z.infer<typeof GeneratedTagSchema>, 'reason'> & { reason?: string | UnreadableString };

export type GeneratorFn = (
  context: string | UnreadableString,
  categories: Record<string, CategoryConfig>,
  workspaceId: string,
) => Promise<GeneratedTag[]>;

export type TagGenerationJobData = z.infer<typeof TagGenerationJobDataSchema>;

export type PersistedTag = z.infer<typeof PersistedTagSchema>;

export type TagGenerationResult = z.infer<typeof TagGenerationResultSchema>;

export type TagGenerationError = z.infer<typeof TagGenerationErrorSchema>;

/** A category definition aggregated across channels for cross-channel autocomplete/auto-fill. */
export type CategoryCatalogEntry = CategoryConfig & { name: string };

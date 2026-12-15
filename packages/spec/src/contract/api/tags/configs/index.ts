import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { TAG_FORMAT_MESSAGE, TAG_FORMAT_REGEX, TagsConfigShapeSchema } from '../../../types.js';
import { TagMethod } from '../../../enums.js';

// `/configs` (tagsConfigsRouter), moved out of tags/: its contracts and its own copies of the schemas.

// Tags on any entity, and the tag configs (dashboard login). The bodies are the ones the backend
// validated with validateZod before (moved here from apps/backend/src/tags/schema.ts, which
// re-exports them).

const TagMethodSchema = z.nativeEnum(TagMethod);
const TagNameSchema = z.string().regex(TAG_FORMAT_REGEX, TAG_FORMAT_MESSAGE);
const override = z.boolean().optional();
const configKey = z.string().min(1).nullable().optional();
const source = { sourceId: z.string().min(1), sourceType: z.string().min(1) };

const CreateTagBodySchema = z.object({ ...source, tagCategory: TagNameSchema, tag: TagNameSchema, method: TagMethodSchema, override, configKey });
const UpdateTagBodySchema = z.object({ ...source, tagCategory: TagNameSchema, oldTag: TagNameSchema, newTag: TagNameSchema, override, configKey });
const DeleteTagBodySchema = z.object({ ...source, tagCategory: TagNameSchema, tag: TagNameSchema, override, configKey });
const SetManualTagsBodySchema = z.object({ ...source, tagCategory: TagNameSchema, tags: z.array(TagNameSchema), override, configKey });
const CreateTagsConfigBodySchema = z.object({ configKey: z.string().min(1), sourceType: z.string().min(1), config: TagsConfigShapeSchema });
const UpdateTagsConfigBodySchema = z.object({ config: TagsConfigShapeSchema });

const configKeyParam = z.object({ configKey: z.string().min(1) });
const dateish = z.union([z.date(), z.string()]);
/** A tag on an entity, as stored. */
const tagRow = z.object({
  id: z.string(),
  sourceId: z.string(),
  sourceType: z.string(),
  workspaceId: z.string(),
  configKey: z.string().nullable(),
  tagCategory: z.string(),
  tag: z.string(),
  method: z.string(),
  /** Sealed (Tag.reason). */
  reason: unreadableString().nullable(),
  createdBy: z.string().nullable(),
  updatedBy: z.string().nullable(),
  createdAt: dateish,
  updatedAt: dateish,
  isDeleted: z.boolean(),
});
/** A tags config, as stored (`config` is its TagsConfigShape JSON). */
const configRow = z.object({
  id: z.string(),
  configKey: z.string(),
  sourceType: z.string(),
  workspaceId: z.string(),
  config: z.unknown(),
  createdBy: z.string().nullable(),
  updatedBy: z.string().nullable(),
  createdAt: dateish,
  updatedAt: dateish,
  isDeleted: z.boolean(),
});

// A desk email's tags (/tags/entity/desk-email/:emailId).
const emailId = z.object({ emailId: z.string().min(1) });
/** Checked by the controller (format, and the category's allowed tags), as before. */
const deskEmailTag = z.object({ category: z.unknown().optional(), tag: z.unknown().optional() });

/** `/tags/configs`: `/categories-catalog` before `/:configKey`. */
export const tagsConfigs = route('/configs', {
  // The tag configs (/tags/configs).
  list: { method: 'GET', path: '', query: z.object({ sourceType: z.string().optional() }), response: z.object({ configs: z.array(configRow) }) },
  categoriesCatalog: {
    method: 'GET',
    path: '/categories-catalog',
    query: z.object({ sourceType: z.string().optional() }),
    response: z.object({
      catalog: z.array(
        z.object({
          name: z.string(),
          method: z.enum(['manual', 'llm']),
          color: z.string().optional(),
          count: z.number().optional(),
          tags: z.array(z.string()).optional(),
          is_new_tag_allowed: z.boolean().optional(),
          blacklist: z.array(z.string()).optional(),
          prompt: z.string().optional(),
        }),
      ),
    }),
  },
  get: { method: 'GET', path: '/:configKey', params: configKeyParam, response: z.object({ config: configRow }) },
  /** Answers 201. */
  create: { method: 'POST', path: '', body: CreateTagsConfigBodySchema, response: z.object({ config: configRow }) },
  update: { method: 'POST', path: '/:configKey/update', params: configKeyParam, body: UpdateTagsConfigBodySchema, response: z.object({ config: configRow }) },
  delete: { method: 'POST', path: '/:configKey/delete', params: configKeyParam, response: z.object({ success: z.boolean() }) },
});

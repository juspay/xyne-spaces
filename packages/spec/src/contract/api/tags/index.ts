import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../core/unreadable-string.js';
import { TAG_FORMAT_MESSAGE, TAG_FORMAT_REGEX, TagsConfigShapeSchema } from '../../types.js';
import { TagMethod } from '../../enums.js';
import { tagsConfigs } from './configs/index.js';

// Tags on any entity, and the tag configs (dashboard login). The bodies are the ones the backend
// validated with validateZod before (moved here from apps/backend/src/tags/schema.ts, which
// re-exports them).

export const TagMethodSchema = z.nativeEnum(TagMethod);
const TagNameSchema = z.string().regex(TAG_FORMAT_REGEX, TAG_FORMAT_MESSAGE);
const override = z.boolean().optional();
const configKey = z.string().min(1).nullable().optional();
const source = { sourceId: z.string().min(1), sourceType: z.string().min(1) };

export const CreateTagBodySchema = z.object({ ...source, tagCategory: TagNameSchema, tag: TagNameSchema, method: TagMethodSchema, override, configKey });
export const UpdateTagBodySchema = z.object({ ...source, tagCategory: TagNameSchema, oldTag: TagNameSchema, newTag: TagNameSchema, override, configKey });
export const DeleteTagBodySchema = z.object({ ...source, tagCategory: TagNameSchema, tag: TagNameSchema, override, configKey });
export const SetManualTagsBodySchema = z.object({ ...source, tagCategory: TagNameSchema, tags: z.array(TagNameSchema), override, configKey });
export const CreateTagsConfigBodySchema = z.object({ configKey: z.string().min(1), sourceType: z.string().min(1), config: TagsConfigShapeSchema });
export const UpdateTagsConfigBodySchema = z.object({ config: TagsConfigShapeSchema });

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

/** `/tags`. Key order is the mount order (as tags/routes.ts). */
export const tags = route('/tags', {
  // The tag routes (/tags). Query params are checked by the controller, as before.
  uniqueValues: {
    method: 'GET',
    path: '/unique-values',
    query: z.object({ categoryName: z.string().optional(), sourceType: z.string().optional() }),
    response: z.object({ values: z.array(z.string()) }),
  },
  /** Tag ids (comma-separated) to their display values. */
  byIds: { method: 'GET', path: '/by-ids', query: z.object({ ids: z.string().optional() }), response: z.object({ tags: z.array(z.object({ id: z.string(), tag: z.string(), method: z.string() })) }) },
  list: {
    method: 'GET',
    path: '',
    query: z.object({ sourceId: z.string().optional(), sourceType: z.string().optional(), tagCategory: z.string().optional() }),
    response: z.object({ tags: z.array(tagRow) }),
  },
  /** Answers 201. */
  create: { method: 'POST', path: '', body: CreateTagBodySchema, response: z.object({ tag: tagRow }) },
  /** Sets the manual tags of one category on an entity (replaces them). */
  setManual: { method: 'POST', path: '/set-manual', body: SetManualTagsBodySchema, response: z.object({ tags: z.array(z.object({ tagCategory: z.string(), tag: z.string(), method: TagMethodSchema, reason: z.string().nullable().optional() })) }) },
  update: { method: 'POST', path: '/update', body: UpdateTagBodySchema, response: z.object({ tag: tagRow }) },
  /** Accepts an AI-suggested tag: its method flips from llm to manual, same id. */
  confirm: { method: 'POST', path: '/confirm', body: z.object({ tagId: z.string().min(1) }), response: z.object({ tag: tagRow }) },
  delete: { method: 'POST', path: '/delete', body: DeleteTagBodySchema, response: z.object({ success: z.boolean() }) },
  configs: tagsConfigs,
  deskEmail: { method: 'GET', path: '/entity/desk-email/:emailId', params: emailId, response: z.object({
      groups: z.array(
        z.object({
          category: z.string(),
          color: z.string().optional(),
          tags: z.array(z.object({ tag: z.string(), reason: unreadableString().nullable().optional() })),
          configOptions: z
            .object({ method: z.string(), allowedTags: z.array(z.string()), maxCount: z.number().optional(), isNewTagAllowed: z.boolean().optional() })
            .optional(),
        }),
      ),
    }) },
  deskEmailAdd: { method: 'POST', path: '/entity/desk-email/:emailId', params: emailId, body: deskEmailTag, response: z.object({ success: z.boolean(), /** The tag was already there (idempotent). */ existed: z.boolean().optional() }) },
  deskEmailRemove: { method: 'POST', path: '/entity/desk-email/:emailId/remove', params: emailId, body: deskEmailTag, response: z.object({ success: z.boolean() }) },
});

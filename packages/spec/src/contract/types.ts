// Types, schemas and constants the contracts are built from, one section per area.
import { z } from 'zod';

// ─── callAudit ───────────────────────────────────────────────────────────────────────────────────

/** Limits of a rule book, in characters except for `rules`. */
export const CALL_AUDIT_LIMITS = {
  bookName: 120,
  bookDescription: 500,
  /** Rules in one book. */
  rules: 50,
  ruleName: 120,
  ruleContent: 1500,
} as const;

/** Limits of one audit run on a desk's calls. */
export const CALL_AUDIT_RUN_LIMITS = {
  /** Calls in one run. */
  calls: 100,
  /** The furthest back "the last N days" goes. */
  days: 90,
} as const;

/** Given as a call's agent id when the call was matched to no Spaces user. */
export const UNMATCHED_AGENT = 'unmatched';

// ─── channel ─────────────────────────────────────────────────────────────────────────────────────

/** Longest app id accepted in channel_published_tabs.appId (ids are 25-char cuids). */
export const MAX_PUBLISHED_APP_ID_LENGTH = 64;

// ─── deskMetrics ─────────────────────────────────────────────────────────────────────────────────

export const DESK_METRICS_MAX_AGGREGATE_DESKS = 20;

// Agent-facing API — GET /api/desk-metrics/desks and
// POST /api/desk-metrics/claw/query, behind the spaces-desk-metrics MCP tool.
export const DESK_METRIC_KEYS = [
  'frt',
  'rt',
  'csat',
  'counts',
  'priority',
  'trend',
  'agents',
  'tags',
  'aiCategories',
  'customFields',
  'tickets',
] as const;

// ─── flowPlan ────────────────────────────────────────────────────────────────────────────────────

export const FlowStepGateSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('confirmation'), prompt: z.string().optional() }),
  z.object({ type: z.literal('form'), formId: z.string().min(1) }),
]);

export const FlowPlanGroupSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  // Absent in plans saved before groups joined the DAG — defaulted on parse;
  // normalizeFlowPlan additionally migrates members' external parents here.
  parentIds: z.array(z.string()).default([]),
  order: z.number().optional(),
  groupId: z.string().nullable().optional(),
});

export const FlowPlanNodeSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().optional(),
  assignedTo: z.string().nullable().optional(),
  parentIds: z.array(z.string()),
  order: z.number(),
  gate: FlowStepGateSchema.optional(),
  groupId: z.string().nullable().optional(),
});

export const FlowDecisionRouteSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  value: z.string().optional(),
  targetId: z.string().min(1),
});

export const FlowPlanDecisionSchema = z.object({
  id: z.string().min(1),
  parentNodeId: z.string().min(1),
  fieldId: z.string().min(1),
  fieldName: z.string().min(1),
  fieldType: z.enum(['STRING', 'BOOLEAN', 'SINGLE_SELECT']),
  operator: z.enum(['equals', 'notEquals']).optional(),
  comparisonValue: z.string().optional(),
  routes: z.array(FlowDecisionRouteSchema),
});

export const FlowPlanSchema = z.object({
  version: z.literal(2),
  nodes: z.array(FlowPlanNodeSchema),
  groups: z.array(FlowPlanGroupSchema).optional(),
  decisions: z.array(FlowPlanDecisionSchema).optional(),
  updatedAt: z.number(),
});

// ─── flowSchema ──────────────────────────────────────────────────────────────────────────────────

/**
 * - EPHEMERAL  → card shown to the one recipient
 * - OPENSCREEN → same payload, opened as a popup regardless of where it was posted
 */
export const MESSAGE_DELIVERY = ['EPHEMERAL', 'OPENSCREEN'] as const;

// ─── notificationKeywords ────────────────────────────────────────────────────────────────────────

// Validation and normalization for the per-user keyword-notification list
// ("highlight words"). Shared between the client and server Zero mutators so
// both sides accept/reject exactly the same input.

export const MAX_NOTIFICATION_KEYWORDS = 50;

export const MAX_NOTIFICATION_KEYWORD_LENGTH = 80;

// ─── sdlc ────────────────────────────────────────────────────────────────────────────────────────

export const SDLC_ENTITY_TYPES = [
  "CANVAS",
  "TICKET",
  "CHANNEL",
  "CONVERSATION",
  "MESSAGE",
  "EMAIL",
  "CALL",
  "RECORDING",
  "ATTACHMENT",
  "PULL_REQUEST",
  "REPOSITORY",
  "WORKFLOW_EXECUTION",
  "WORKFLOW",
  "TRACK",
  "FOLDER",
  "LINK",
  "AGENT",
] as const;

export const sdlcEntityTypeSchema = z.enum(SDLC_ENTITY_TYPES);

/**
 * A folder's or a track's chosen icon: an @xyne/icons name, which is lowercase
 * words joined by hyphens.
 */
export const sdlcIconNameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

export const sdlcHubPinSchema = z.object({
  targetType: z.enum(["CANVAS", "SKILL"]),
  targetId: z.string().min(1).max(64),
  /** `hub` pins for every member, `me` for the caller's own runs. */
  scope: z.enum(["hub", "me"]),
  pinned: z.boolean(),
});

/** Relation types a user may create or delete through the generic link API. */
export const SDLC_CONTENT_RELATION_TYPES = [
  "TICKET",
  "CONTEXT",
  "PULL_REQUEST",
  "DISCUSSION",
  "TRACK_ITEM",
  "CALL",
] as const;

export const sdlcContentRelationTypeSchema = z.enum(SDLC_CONTENT_RELATION_TYPES);

export const entityLinkContextSchema = z.object({
  sourceType: z.enum([
    "CANVAS",
    "TRACK",
    "FOLDER",
    "ATTACHMENT",
    "LINK",
  ]),
  sourceId: z.string().min(1),
  linkId: z.string().min(1),
  /**
   * A folder's conversation is filed on its track as well, so the track's list
   * shows everything discussed anywhere inside it. The flat relation, not a
   * second DISCUSSION row: DISCUSSION has to stay one per conversation or
   * resolveInheritedOwner picks between owners arbitrarily.
   */
  trackRollUp: z
    .object({ trackId: z.string().min(1), linkId: z.string().min(1) })
    .optional(),
});

export const SDLC_TRACK_STATUSES = ["ACTIVE", "COMPLETED", "ARCHIVED"] as const;

export const sdlcTrackStatusSchema = z.enum(SDLC_TRACK_STATUSES);

export const createSdlcChannelSchema = z.object({
  projectId: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  repoIds: z.array(z.string().min(1)).max(100).default([]),
});

export const addSdlcChannelRepositoriesSchema = z.object({
  repoIds: z.array(z.string().min(1)).min(1).max(100),
});

export const attachSdlcRepositorySchema = z.object({
  projectId: z.string().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  url: z.string().trim().min(1).max(2048),
  // Omitted: the Provider's default branch, or main when it cannot be read.
  baseBranch: z.string().trim().min(1).max(255).optional(),
  // Required only when more than one credential serves the link's host.
  credentialId: z.string().min(1).optional(),
});

export const resolveSdlcRepositoryLinkSchema = z.object({
  projectId: z.string().min(1),
  url: z.string().trim().min(1).max(2048),
});

export const SDLC_VCS_PROVIDERS = ["GITHUB", "BITBUCKET_SERVER"] as const;

export const sdlcVcsProviderSchema = z.enum(SDLC_VCS_PROVIDERS);

export const SDLC_GITHUB_HOST = "github.com";

const sdlcCredentialNameSchema = z.string().trim().min(1).max(80);

export const sdlcGithubTokenSchema = z
  .string()
  .trim()
  .min(20)
  .max(512)
  .regex(
    /^github_pat_[A-Za-z0-9_]+$/,
    "Enter a GitHub fine-grained personal access token",
  );

export const sdlcBitbucketTokenSchema = z
  .string()
  .trim()
  .min(20)
  .max(512)
  .regex(/^[A-Za-z0-9+/=_-]+$/, "Enter a Bitbucket personal HTTP access token");

const sdlcBitbucketHostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/, "Enter a host name such as bitbucket.example.com")
  .refine((host) => host !== SDLC_GITHUB_HOST, "Use the GitHub provider for github.com");

export const createSdlcVcsCredentialSchema = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("GITHUB"),
    name: sdlcCredentialNameSchema,
    token: sdlcGithubTokenSchema,
  }),
  z.object({
    provider: z.literal("BITBUCKET_SERVER"),
    name: sdlcCredentialNameSchema,
    host: sdlcBitbucketHostSchema,
    token: sdlcBitbucketTokenSchema,
  }),
]);

export const updateSdlcVcsCredentialSchema = z
  .object({
    name: sdlcCredentialNameSchema.optional(),
    token: z.string().trim().min(20).max(512).optional(),
  })
  .refine((value) => value.name !== undefined || value.token !== undefined, {
    message: "Provide a name or a token",
  });

export const checkSdlcRepositoryAccessSchema = z.object({
  force: z.boolean().default(false),
});

export const setSdlcArtifactArchivedSchema = z.object({
  archived: z.boolean(),
});

export type SandboxSetupStep =
  | { type: 'install'; packages: string[]; cmd?: string }
  | {
      type: 'services';
      cmd: string;
      markerPath?: string;
      healthCheck?: {
        cmd: string;
        successCondition: 'all-healthy' | 'all-up';
        intervalMs: number;
        timeoutMs: number;
      };
    }
  | { type: 'devserver'; name: string; cmd: string; cwd: string; markerPath?: string }
  | { type: 'run'; label: string; cmd: string; cwd?: string; timeoutMs?: number };

/** A sandbox profile's config, as claw-auth validates it (RepoSetupConfig in xyne-claw-shared). */
export interface SandboxProfileConfig {
  slug: string;
  name: string;
  description: string;
  repoUrl?: string;
  defaultBranch: string;
  cloneDepth?: number;
  cloneTimeoutMs?: number;
  workDir: string;
  template: string;
  sessionTimeoutMs?: number;
  idleTimeoutMs?: number;
  readyTimeoutMs?: number;
  writeSessionTimeoutMs?: number;
  writeIdleTimeoutMs?: number;
  readFirst?: boolean;
  skipBakedCloneWait?: boolean;
  steps: SandboxSetupStep[];
  ports?: Record<string, number>;
  auxRepos?: { name: string; url: string; defaultBranch: string; workDir: string }[];
}

export const listSdlcEntityLinksSchema = z.object({
  channelId: z.string().min(1),
  entityType: sdlcEntityTypeSchema,
  entityId: z.string().min(1),
  relationType: z.string().min(1).optional(),
  otherType: sdlcEntityTypeSchema.optional(),
  limit: z.number().int().min(1).max(200).default(100),
});

export const createSdlcLinkSchema = z.object({
  sourceType: sdlcEntityTypeSchema,
  sourceId: z.string().min(1),
  targetType: sdlcEntityTypeSchema,
  targetId: z.string().min(1),
  // Content relations only: membership is not a link a caller may forge.
  relationType: sdlcContentRelationTypeSchema,
});

export const createSdlcTrackSchema = z.object({
  repoId: z.string().min(1).optional(),
  channelId: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).optional(),
});

/** A wiki page's folders under its scope; a page title. */
export const sdlcWikiFolderPathSchema = z
  .string()
  .trim()
  .max(512)
  .describe('Folders under the wiki scope, separated by "/". Empty is the scope root.');

export const sdlcWikiTitleSchema = z.string().trim().min(1).max(255);

/** A Wiki page on the artifact create endpoint: same row shape, placed by the Wiki store. */
export const createSdlcClawWikiPageSchema = z.object({
  artifactType: z.literal("WIKI"),
  channelId: z.string().min(1),
  // Absent is the Hub Wiki.
  repoId: z.string().min(1).optional(),
  folderPath: sdlcWikiFolderPathSchema.optional(),
  title: sdlcWikiTitleSchema,
  markdown: z.string().min(1).max(5_000_000),
});

const sdlcWikiHeadingSchema = z.string().trim().min(1).max(255);

const sdlcWikiCanvasIdSchema = z.string().min(1);

export const sdlcWikiPageActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    folderPath: sdlcWikiFolderPathSchema.optional(),
    title: sdlcWikiTitleSchema,
    markdown: z.string().min(1).max(5_000_000),
  }),
  z.object({
    action: z.literal("update"),
    canvasId: sdlcWikiCanvasIdSchema,
    title: sdlcWikiTitleSchema.optional(),
    markdown: z.string().min(1).max(5_000_000),
  }),
  z.object({
    action: z.literal("replace_section"),
    canvasId: sdlcWikiCanvasIdSchema,
    heading: sdlcWikiHeadingSchema,
    markdown: z.string().min(1).max(1_000_000),
  }),
  z.object({
    action: z.literal("insert_section"),
    canvasId: sdlcWikiCanvasIdSchema,
    heading: sdlcWikiHeadingSchema,
    markdown: z.string().min(1).max(1_000_000),
  }),
  z.object({
    action: z.literal("remove_section"),
    canvasId: sdlcWikiCanvasIdSchema,
    heading: sdlcWikiHeadingSchema,
  }),
  z.object({
    action: z.literal("move"),
    canvasId: sdlcWikiCanvasIdSchema,
    folderPath: sdlcWikiFolderPathSchema,
    title: sdlcWikiTitleSchema.optional(),
  }),
]);

/** Which Wiki: a repository's, or the Hub Wiki when `repoId` is absent. */
const sdlcWikiScopeSchema = z.object({
  channelId: z.string().min(1),
  repoId: z.string().min(1).optional(),
});

export const listSdlcWikiPagesSchema = sdlcWikiScopeSchema.extend({
  includeArchived: z.boolean().optional(),
});

export const writeSdlcWikiPageSchema = sdlcWikiScopeSchema.extend({
  generationCommit: z.string().trim().min(1).max(255).optional(),
  page: sdlcWikiPageActionSchema,
});

export const createSdlcPullRequestSchema = z.object({
  repoId: z.string().min(1),
  title: z.string().trim().min(1).max(256),
  body: z.string().max(65_536).default(""),
  head: z.string().trim().min(1).max(255),
  base: z.string().trim().min(1).max(255),
  draft: z.boolean().default(true),
});

export const sdlcRepoIdsSchema = z.array(z.string().min(1)).max(50).optional();

export const createSdlcClawArtifactSchema = z.object({
  repoId: z.string().min(1).optional(),
  repoIds: sdlcRepoIdsSchema,
  // The hub to write into. A repository sits in several, so it cannot be inferred.
  channelId: z.string().min(1).optional(),
  // The artifact type (PRDs, Tech Docs, ...), stored as a CanvasFolder; tools call it artifactTypeId.
  folderId: z.string().min(1),
  title: z.string().trim().min(1).max(255),
  markdown: z.string().min(1).max(5_000_000),
  relatedCanvasIds: z.array(z.string().min(1)).optional(),
  trackId: z.string().min(1).optional(),
  // Track folder: an SdlcFolder inside trackId to file the artifact under instead of the track root.
  trackFolderId: z.string().min(1).optional(),
});

/** Every SDLC document is a Canvas plus an SdlcArtifact row; artifactType picks the placement. */
export const createSdlcClawDocumentSchema = z.union([
  createSdlcClawWikiPageSchema,
  createSdlcClawArtifactSchema,
]);

export const updateSdlcClawArtifactSchema = z.object({
  repoId: z.string().min(1).optional(),
  channelId: z.string().min(1).optional(),
  canvasId: z.string().min(1),
  title: z.string().trim().min(1).max(255).optional(),
  markdown: z.string().min(1).max(5_000_000).optional(),
  relatedCanvasIds: z.array(z.string().min(1)).optional(),
}).refine((input) => input.markdown !== undefined || input.title !== undefined || !!input.relatedCanvasIds?.length, {
  message: "Provide markdown, title or relatedCanvasIds",
});

export const editSdlcClawArtifactSectionSchema = z.object({
  canvasId: z.string().min(1),
  action: z.enum(["replace_section", "insert_section", "remove_section"]),
  heading: z.string().trim().min(1).max(255),
  markdown: z.string().min(1).max(5_000_000).optional(),
});

/** parentId is a folder inside the artifact's track, or the track itself for its root. */
export const moveSdlcClawArtifactSchema = z.object({
  canvasId: z.string().min(1),
  // Track or track folder; Hub Knowledge has no track, so it ignores this.
  parentId: z.string().min(1).optional(),
  // New artifact type.
  folderId: z.string().min(1).optional(),
});

export const createSdlcClawTrackFolderSchema = z.object({
  channelId: z.string().min(1),
  trackId: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  parentTrackFolderId: z.string().min(1).optional(),
});

export const archiveSdlcClawArtifactSchema = z.object({
  canvasId: z.string().min(1),
  archived: z.boolean(),
  generationCommit: z.string().trim().min(1).max(255).optional(),
  repoId: z.string().min(1).optional(),
});

export const createSdlcClawLinkSchema = createSdlcLinkSchema.extend({
  channelId: z.string().min(1).optional(),
  repoId: z.string().min(1).optional(),
  repoIds: sdlcRepoIdsSchema,
});

export const createSdlcArtifactTypeSchema = z.object({
  repoId: z.string().min(1).optional(),
  channelId: z.string().min(1),
  name: z.string().trim().min(1).max(80),
});

// ─── tags ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Canonical tag-name format: lowercase, hyphen-separated, alphanumeric segments.
 *
 * Used by:
 *  - Backend  (backend/src/tags/schema.ts) – `TagNameSchema` validation
 *  - Frontend (dashboard/.../ui/TagChipInput/TagChipInput.tsx) – normalizes chip input
 */
export const TAG_FORMAT_REGEX = /^[a-z][a-z0-9]*(-[a-z][a-z0-9]*)*$/;

export const TAG_FORMAT_MESSAGE = 'must be lowercase, hyphen-separated, alphanumeric segments';

export interface DuplicateTag {
  value: string;
  index: number;
}

/**
 * Finds case-insensitive duplicate entries in a list of tag names.
 *
 * Used by:
 *  - Backend  (backend/src/tags/schema.ts) – rejects duplicate `tags`/`blacklist` entries
 *  - Frontend (dashboard/.../DeskSettings/TagGenerationConfig.tsx) – inline validation before save
 *
 * Returns one entry per duplicate occurrence (i.e. the second, third, ... occurrence of a
 * repeated value), each with the original casing and its index in the input list.
 */
export const findDuplicateTags = (list: string[] | undefined): DuplicateTag[] => {
  if (!list) return [];
  const seen = new Set<string>();
  const duplicates: DuplicateTag[] = [];
  list.forEach((tag, index) => {
    const key = tag.toLowerCase();
    if (seen.has(key)) {
      duplicates.push({ value: tag, index });
    } else {
      seen.add(key);
    }
  });
  return duplicates;
};

/** One tag category of a tags config: how its tags are chosen and what they look like. */
export const CategoryConfigSchema = z
  .object({
    method: z.enum(['manual', 'llm']),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'color must be a valid hex color (e.g. #0891b2)').optional(),
    count: z.number().int().positive().optional(),
    tags: z.array(z.string().regex(TAG_FORMAT_REGEX, TAG_FORMAT_MESSAGE)).optional(),
    is_new_tag_allowed: z.boolean().optional(),
    blacklist: z.array(z.string().regex(TAG_FORMAT_REGEX, TAG_FORMAT_MESSAGE)).optional(),
    prompt: z.string().optional(),
  })
  .superRefine((category, ctx) => {
    for (const { value, index } of findDuplicateTags(category.tags)) {
      ctx.addIssue({ code: 'custom', path: ['tags', index], message: `tag "${value}" already exists` });
    }
    for (const { value, index } of findDuplicateTags(category.blacklist)) {
      ctx.addIssue({ code: 'custom', path: ['blacklist', index], message: `tag "${value}" already exists` });
    }
  });

/** A tags config: categories by name (each name in the tag format). Moved from the backend's tags/schema.ts. */
export const TagsConfigShapeSchema = z.object({
  categories: z.record(z.string(), CategoryConfigSchema).superRefine((categories, ctx) => {
    for (const category of Object.keys(categories)) {
      if (!TAG_FORMAT_REGEX.test(category)) {
        ctx.addIssue({ code: 'custom', path: [category], message: `category ${TAG_FORMAT_MESSAGE}` });
      }
    }
  }),
});

// ─── tickets ─────────────────────────────────────────────────────────────────────────────────────

export const flowStepVisibilitySchemaShape = {
  excludeFlowSteps: z.boolean().optional(),
} as const;

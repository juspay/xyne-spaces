import type { Prisma } from '@prisma/client';
import { api, type RouteQuery, UnreadableString } from '@xyne/spec';
import type { z } from 'zod';
import {
  addCanvasLabelsFor,
  createCanvasFromMarkdown,
  labelsOfCanvases,
  notifyCanvasMention,
  removeCanvasLabelsFor,
  suggestCanvasLabels,
  // uploadCanvasFile, (POST /canvas/claw/upload is commented out)
} from '@/api/canvas/canvas.controller';
import { clawReader } from '@/api/clawReader';
import { ContractError, controller } from '@/framework/api';
import { AppError } from '@/middleware/errorHandler';
// import { uploadSingle } from '@/middleware/upload'; (POST /canvas/claw/upload is commented out)
import { readClawCanvas, writeClawCanvas } from '@/services/clawCanvasContent';

// ─── Canvases for Claw (/canvas/claw/...) ───────────────────────────────────────
// The logic is the dashboard's /canvas routes' (api/canvas/canvas.controller): createCanvasFromMarkdown
// (POST /canvas/create), uploadCanvasFile, suggestCanvasLabels, labelsOfCanvases, addCanvasLabelsFor,
// removeCanvasLabelsFor and notifyCanvasMention. Their refusals are thrown ContractErrors, answered as they are.
// The list and count read the replica with the caller's canvas ACL and workspace.

/** A bad body: the first issue's message. */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: issues[0]?.message ?? 'Invalid request body' });

/** How many of the latest matches `excludeSources` looks through (as the tools' own scan did). */
const EXCLUDE_SOURCES_SCAN = 1000;

/** The contract's fields, and `metadata` for `source` (an unlisted sealed column must not be read). */
const canvasFields = {
  id: true,
  workspaceId: true,
  title: true,
  docType: true,
  visibility: true,
  channelId: true,
  createdBy: true,
  viewAccessId: true,
  lastEditedAt: true,
  createdAt: true,
  updatedAt: true,
  metadata: true,
} as const;

/** The filters as a where; `starred` is the caller's own stars. */
function canvasWhere(q: RouteQuery<typeof api.canvas.claw.count>, userId: string): Prisma.CanvasWhereInput {
  return {
    id: q.ids && { in: q.ids },
    viewAccessId: q.viewAccessIds && { in: q.viewAccessIds },
    channelId: q.channelId,
    projectId: q.projectId,
    folderId: q.folderId === 'none' ? null : q.folderId,
    visibility: q.visibility,
    createdBy: q.createdBy,
    participants: q.editorId ? { some: { userId: q.editorId, role: { in: ['OWNER', 'EDITOR'] } } } : undefined,
    userStatuses: q.starred ? { some: { userId, isStarred: true } } : undefined,
    updatedAt: { gte: q.updatedFrom, lte: q.updatedTo },
  };
}

/** `metadata.source` (a few rows hold the metadata as a JSON string). */
function sourceOf(metadata: unknown): string | null {
  let meta = metadata;
  if (typeof meta === 'string') {
    try {
      meta = JSON.parse(meta);
    } catch {
      return null;
    }
  }
  const source = meta && typeof meta === 'object' && !Array.isArray(meta) ? (meta as Record<string, unknown>).source : undefined;
  return typeof source === 'string' ? source : null;
}

/** GET /canvas/claw: the matching canvases the caller can read, last updated first. */
export const clawCanvases = controller(api.canvas.claw.list, { encryptAnswer: true }, async ({ query, user }) => {
  const reader = clawReader(user);
  const byId = !!(query.ids || query.viewAccessIds);
  const exclude = query.excludeSources && new Set(query.excludeSources);
  let rows = await reader.db.canvas.findMany({
    where: await reader.scope('canvas', canvasWhere(query, user!.id)),
    select: { ...canvasFields, content: query.withContent === true },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    // By id: every match. Leaving sources out: the latest matches, paged once filtered.
    ...(byId ? {} : exclude ? { take: EXCLUDE_SOURCES_SCAN } : { take: query.limit, skip: query.offset }),
  });
  if (exclude) {
    rows = rows.filter((row) => !exclude.has(sourceOf(row.metadata) ?? ''));
    if (!byId) rows = rows.slice(query.offset, query.offset + query.limit);
  }
  return {
    canvases: rows.map(({ metadata, lastEditedAt, createdAt, updatedAt, ...row }) => ({
      ...row,
      lastEditedAt: lastEditedAt?.toISOString() ?? null,
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
      source: sourceOf(metadata),
    })),
  };
});

/** GET /canvas/claw/count */
export const clawCanvasCount = controller(api.canvas.claw.count, async ({ query, user }) => {
  const reader = clawReader(user);
  return { count: await reader.db.canvas.count({ where: await reader.scope('canvas', canvasWhere(query, user!.id)) }) };
});

/** POST /canvas/claw/create: a canvas from markdown, `title` encrypted (and echoed back encrypted). */
export const clawCreateCanvas = controller(
  api.canvas.claw.create,
  {
    invalidRequest,
  },
  async ({ body, user }, reply) => {
    const { title, ...rest } = body;
    const stored = title === undefined ? undefined : title;
    const created = await createCanvasFromMarkdown(user, { ...rest, ...(stored !== undefined ? { title: stored } : {}) });
    reply.status(201);
    // The title as the caller sent it, opened only as the answer goes out.
    return { ...created, title: title as UnreadableString };
  },
);

// /**
 // * POST /canvas/claw/upload: one multipart file `file` (the dashboard's upload step), for a canvas the caller may edit.
 // * Commented out: no client calls it, so it is no plaintext upload path.
 // */
// export const clawCanvasUpload = controller(
  // api.canvas.claw.upload,
  // {
    // upload: uploadSingle(),
    // // Only a body that is not an object (a JSON array) fails: it has no canvasId, as answered before.
    // invalidRequest: () => new ContractError(400, { error: 'Canvas ID is required' }),
  // },
  // async ({ body, user, files }) => uploadCanvasFile(user, body, files?.[0]),
// );

/** GET /canvas/claw/labels/suggestions?query=&offset=&limit= */
export const clawCanvasLabelSuggestions = controller(api.canvas.claw.labelSuggestions, async ({ query, user }) =>
  suggestCanvasLabels(user, query),
);

/** GET /canvas/claw/labels?canvasIds= */
export const clawCanvasLabels = controller(api.canvas.claw.labels, async ({ query, user }) => labelsOfCanvases(user, query));

/** POST /canvas/claw/:canvasId/labels */
export const clawAddCanvasLabels = controller(api.canvas.claw.addLabels, async ({ params, body, user }) =>
  addCanvasLabelsFor(user, params, body),
);

/** DELETE /canvas/claw/:canvasId/labels */
export const clawRemoveCanvasLabels = controller(api.canvas.claw.removeLabels, async ({ params, body, user }) =>
  removeCanvasLabelsFor(user, params, body),
);

/** An AppError as the route's own answer, with its code. */
const refusal = (error: unknown) =>
  error instanceof AppError ? new ContractError(error.statusCode, { error: error.message, ...(error.code ? { code: error.code } : {}) }) : error;

/** GET /canvas/claw/:canvasId/content?versionId= */
export const clawCanvasContent = controller(api.canvas.claw.content, { encryptAnswer: true }, async ({ params, query, user, transitCaller }) =>
  readClawCanvas(user, params.canvasId, query, transitCaller).catch((error) => {
    throw refusal(error);
  }),
);

/** POST /canvas/claw/:canvasId/write */
export const clawCanvasWrite = controller(api.canvas.claw.write, { invalidRequest }, async ({ params, body, user }) =>
  writeClawCanvas(user, params.canvasId, body).catch((error) => {
    throw refusal(error);
  }),
);

/** POST /canvas/claw/:canvasId/mentions */
export const clawCanvasMentions = controller(api.canvas.claw.mentions, async ({ params, body, user }) =>
  notifyCanvasMention(user, params, body),
);

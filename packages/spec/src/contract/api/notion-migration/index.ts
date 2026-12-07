import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ── Notion migration (/notion-migration): OAuth + personal access token, OAuth callback, history, Organise, import, discard ──

const importSummary = z.object({
  created: z.number(),
  updated: z.number(),
  joined: z.number(),
  skipped: z.number(),
  folders: z.number(),
  attachments: z.number(),
  comments: z.number(),
  pagesRead: z.number().optional(),
  rowsInTables: z.number().optional(),
  accessRemoved: z.array(z.string()),
  warnings: z.array(z.string()),
  failed: z.array(z.object({
    what: z.enum(['page', 'database', 'file', 'comments', 'users']),
    title: z.string(),
    reason: z.string(),
    kept: z.boolean().optional(),
  })),
  unresolvedUsers: z.array(z.object({ name: z.string(), email: z.string().optional() })),
  canvases: z.array(z.object({
    title: z.string(),
    url: z.string(),
    status: z.enum(['created', 'updated', 'unchanged', 'joined']),
    moved: z.boolean().optional(),
    where: z.string().optional(),
    rows: z.number().optional(),
    access: z.enum(['public', 'private']),
    ownerEmail: z.string().optional(),
    sharedWith: z.array(z.string()).optional(),
  })),
});

/** One page or database in an OAuth import: a row in Organise. */
const notionPage = z.object({
  key: z.string(),
  title: z.string(),
  kind: z.enum(['page', 'database']),
  parentKey: z.string().nullable(),
  depth: z.number(),
  /** The importer created it in Notion, so they choose where it goes. */
  canPlace: z.boolean(),
  owner: z.string().optional(),
  notionOwner: z.string().optional(),
  /** Someone else's page (OAuth imports): the access the importer gets on it. */
  access: z.enum(['editor', 'viewer']).optional(),
  /** Its Notion creator isn't on Spaces, or couldn't be identified: the page won't be imported. */
  noOwner: z.enum(['not_on_spaces', 'unknown']).optional(),
  /** A database: how many of its rows are written inside its canvas. */
  rows: z.number().optional(),
  /** Already in Spaces: where it is now. */
  current: z.object({
    channelId: z.string().nullable(),
    channelName: z.string().optional(),
    folderId: z.string().nullable(),
    folderName: z.string().optional(),
    placedBy: z.string().optional(),
  }).optional(),
});

/** An import as the dashboard sees it (no storage locations). */
const importJob = z.object({
  id: z.string(),
  kind: z.enum(['token', 'oauth', 'combined', 'integration']),
  userId: z.string(),
  userEmail: z.string(),
  workspaceId: z.string(),
  status: z.enum(['collecting', 'awaiting_review', 'ingesting', 'completed', 'failed', 'cancelled']),
  notionWorkspace: z.string().optional(),
  notionWorkspaceId: z.string().optional(),
  log: z.array(z.string()),
  pages: z.array(notionPage).optional(),
  summary: importSummary.optional(),
  error: z.string().optional(),
  startedAt: z.number(),
  updatedAt: z.number(),
  finishedAt: z.number().optional(),
});

const jobParams = z.object({ id: z.string() });

/** `/notion-migration`: Notion imports. Key order is the mount order. */
export const notionMigration = route('/notion-migration', {
  /** Notion → here (no sign-in; trusts only the signed state). Always answers an HTML page. */
  oauthCallback: {
    method: 'GET',
    path: '/oauth/callback',
    query: z.object({ state: z.unknown().optional(), error: z.unknown().optional(), code: z.unknown().optional() }),
    response: z.never(),
    html: true,
  },
  /**
   * OAuth + personal access token: checks the token (the user's own), keeps it for 10 minutes and
   * answers Notion's consent URL. The import starts when Notion calls back.
   */
  combinedImport: {
    method: 'POST',
    path: '/combined-import',
    body: z.object({ token: z.unknown().optional(), probe: z.boolean().optional() }),
    response: z.object({ url: z.string() }),
  },
  mine: {
    method: 'GET',
    path: '/mine',
    response: z.object({ jobs: z.array(importJob) }),
  },
  job: {
    method: 'GET',
    path: '/jobs/:id',
    params: jobParams,
    response: importJob,
  },
  /** Organise: the channels the signed-in user can put their pages into. */
  channels: {
    method: 'GET',
    path: '/channels',
    response: z.object({ channels: z.array(z.object({ id: z.string(), name: z.string(), members: z.number() })) }),
  },
  /** Organise: folders in one of those channels (404 when they aren't in it). */
  channelFolders: {
    method: 'GET',
    path: '/channels/:channelId/folders',
    params: z.object({ channelId: z.string() }),
    response: z.object({ folders: z.array(z.object({ id: z.string(), name: z.string() })) }),
  },
  /** Import, after Organise (token and OAuth): { placements: { [pageKey]: { channelId: string | null, folderId?, newFolder? } } }. Checked by the handler. */
  approve: {
    method: 'POST',
    path: '/jobs/:id/approve',
    params: jobParams,
    body: z.object({ placements: z.unknown().optional() }),
    response: importJob,
  },
  /** Discard an import still waiting for review or Organise: nothing was created. */
  cancel: {
    method: 'POST',
    path: '/jobs/:id/cancel',
    params: jobParams,
    response: importJob,
  },
});

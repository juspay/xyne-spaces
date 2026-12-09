import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { jobIdParams, openBody, serviceObject } from '../shared.js';

// ── WhatsApp migration (/migration/whatsapp/...). TICKET-MIGRATION admins. ──
// Imports exported WhatsApp chats, one or many, and reports on and removes earlier imports.
//
// The backend never reads what people wrote. The dashboard opens the export (a .zip) and stages
// its files (`bulkStage`, also for a single import): each a client-encrypted upload under a
// neutral name, their real names one encrypted field. The encryption service reads the stored
// chat one piece at a time (a chat may be a gigabyte; its requests take ten megabytes) and
// returns facts (who, when, what kind) and the text encrypted; previews are built from the
// facts, and messages are composed next to the plaintext. Names of people stay readable, as the
// workspace's own users' are; a sender that is a phone number, the chat's name, file names and
// text are `unreadableString()`.

const ok = <T extends z.ZodType>(data: T) => z.object({ success: z.literal(true), data });

/** The import's name → email mapping: the people its chats mention or send as. */
const mappings = z.array(z.object({ whatsappName: z.string().trim().min(1), email: z.string().trim().toLowerCase().min(1) })).max(10_000).default([]);

/** What an import would bring in, from a staged chat's facts. */
const preview = z.object({
  chatName: unreadableString().nullable(),
  /** Senders and mentioned people: names as written, a phone number encrypted. */
  participants: z.array(unreadableString()),
  messageCount: z.number(),
  mediaReferenceCount: z.number(),
  mediaFilesFound: z.number(),
  missingMediaRefs: z.array(unreadableString()),
  dateRange: z.object({ start: z.string(), end: z.string() }).nullable(),
  /** Participants the mapping does not resolve to a user (create none here): the import needs every one. */
  unresolvedNames: z.array(unreadableString()),
  warnings: z.array(z.string()),
});

/**
 * A staged chat's preview, once its chat is read: reading starts on the first preview (and again
 * when the mapping's names change, which decide its mentions); until it is done the preview is
 * null and `progress` tells how far it got. Ask again to see it.
 */
const stagedPreview = z.object({
  status: z.enum(['reading', 'ready', 'failed']),
  progress: z.object({ piecesRead: z.number(), piecesTotal: z.number() }),
  preview: preview.nullable(),
  error: z.string().nullable(),
});

const stagedJob = z.object({ stagedFileId: z.string().trim().min(1), targetChannelId: z.string().trim().min(1) });

/** `/migration/whatsapp`. Key order is the mount order. */
export const whatsapp = route('/whatsapp', {
  /** A staged chat (`bulkStage`) with the mapping: its preview, or how far its reading got. */
  preview: {
    method: 'POST',
    path: '/preview',
    body: z.object({ stagedFileId: z.string().trim().min(1), mappings }),
    response: ok(stagedPreview),
  },
  /** A staged chat into channel `targetChannelId`: starts the import in the background (`status`). */
  execute: {
    method: 'POST',
    path: '/execute',
    body: z.object({
      stagedFileId: z.string().trim().min(1),
      targetChannelId: z.string().trim().min(1),
      mappings,
      createMissingUsers: z.boolean().optional(),
    }),
    response: ok(z.object({ jobId: z.string() })),
  },
  /**
   * Stages one export's files for an import, single or bulk: multipart `chat` (its chat file;
   * required on the first call, which makes the staged export) and `media` (its other files, in
   * as many calls as the dashboard likes, each naming `stagedFileId`), each a client-encrypted
   * upload under a neutral name. `names` is `WhatsAppExportNames` as JSON (the archive's name,
   * the chat's, and this call's media files', in order), encrypted.
   */
  bulkStage: {
    method: 'POST',
    path: '/bulk/stage',
    body: z.object({ stagedFileId: z.string().trim().min(1).optional(), names: unreadableString() }),
    sourceToDerived: { names: {} },
    response: ok(
      z.object({
        stagedFiles: z.array(z.object({ stagedFileId: z.string(), originalName: unreadableString().nullable(), gcsPath: z.string(), size: z.number() })),
      }),
    ),
  },
  /** Staged chats (`jobs`: each into its channel) with the mapping: each one's preview, as `preview` answers it. */
  bulkPreview: {
    method: 'POST',
    path: '/bulk/preview',
    body: z.object({ jobs: z.array(stagedJob).min(1).max(200), mappings }),
    response: ok(
      z.object({
        validationResults: z.array(stagedJob.extend({ originalName: unreadableString().nullable() }).extend(stagedPreview.shape)),
      }),
    ),
  },
  /** The same `jobs` and mapping, once every preview is ready and clean: starts the imports. */
  bulkStart: {
    method: 'POST',
    path: '/bulk/start',
    body: z.object({ jobs: z.array(stagedJob).min(1).max(200), mappings, createMissingUsers: z.boolean().optional() }),
    response: ok(z.object({ jobs: z.array(stagedJob.extend({ jobId: z.string(), originalName: unreadableString().nullable() })) })),
  },
  /** Earlier imports into a channel. */
  sources: {
    method: 'GET',
    path: '/sources',
    query: z.object({ targetChannelId: z.string().optional() }),
    response: ok(
      z.array(
        z.object({
          externalSourceId: z.string(),
          displayName: z.string(),
          channelId: z.string(),
          chatName: unreadableString().nullable(),
          createdAt: z.string(),
          importedMessageCount: z.number(),
          attachmentCount: z.number(),
        }),
      ),
    ),
  },
  /** An import's progress: names left out (counts only), the chat's name encrypted. */
  status: {
    method: 'GET',
    path: '/status/:jobId',
    params: jobIdParams,
    response: ok(z.looseObject({ chatName: unreadableString().nullable() })),
  },
  /** Removes an earlier import from a channel (a dry run unless `dryRun: false`). */
  purge: {
    method: 'POST',
    path: '/purge',
    body: openBody,
    response: z.object({ success: z.literal(true), data: serviceObject }),
  },
});

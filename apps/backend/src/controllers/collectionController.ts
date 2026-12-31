import type { Readable } from 'node:stream';
import { uploadProblem } from '@xyne/brain-core';
import { brainLocationOf, brainUploadTarget } from '@/services/brain/brainCollection';
import { api } from '@xyne/spec';
import { CollectionRepository } from '../database/repositories/collectionRepository';
import { ContractError, controller, file as fileAnswer, type Reply } from '@/framework/api';
import type { AuthenticatedUser } from '@/types/express';
import { internal } from '@/api/settings.helpers';
import { brainUpload, collectionUpload, versionUpload } from '@/middleware/upload';
import { logger } from '@/utils/logger';
import { attachmentDisposition } from '@/utils/safeAttachmentDownload';
import { z } from 'zod';
import { uploadFilesSchema, DuplicateStrategy } from '../validators/fileUploadValidator';
import { storageService } from '@/services/storage';
import { fileValidationService } from '@/services/fileValidationService';
import { vespaQueue } from '@/queues/vespaQueue';
import { SubApp } from '@/vespa/src/types';
import { orchestratorWrites } from '@/services/indexing/orchestratorClient';
import { fileSchema } from '@/vespa/src/types';
import type { VespaFileDocument, VespaChunkMeta } from '@/vespa/src/types';
import { CollectionPermission } from '@prisma/client';
import { CollectionRole, IngestionStatus } from '@xyne/shared';
import archiver from 'archiver';
import unzipper from 'unzipper';
import {
    parseDriveTarget,
    getMetadata,
    listFolderRecursive,
    DriveNotAccessibleError,
    DriveInvalidLinkError,
    DriveRateLimitedError,
    DriveUnauthorizedError,
    type DriveFile,
} from '@/services/googleDriveImportService';
import { getDriveAccessToken, clearDriveCredentials } from '@/services/driveTokenService';
import { randomUUID } from 'crypto';
import {
    claimDriveImport,
    enqueueDriveImport,
    processDriveImportJob,
    releaseDriveImport,
    writeDriveImportProgress,
    readDriveImportProgress,
} from '@/services/driveImport/driveImportWorker';
import { config } from '@/config/env';
import {
    resolveCollectionAccess,
    listAccessibleRootCollections,
    expandCollectionTrees,
} from '@/services/collectionAccess';
import type { DbCollection } from '@/database/db';

/**
 * Turn a stored chunk into a snippet the PDF text layer will actually contain,
 * for pdf.js find-based highlighting. Docling/PdfJs chunks may carry a leading
 * `[Page N]` marker plus markdown/HTML, but pdf.js's text layer has only plain
 * glyphs — so we strip formatting and collapse whitespace.
 *
 * Length rule: take a base window of words, then extend ONLY to finish the
 * sentence we're in the middle of (up to a hard cap). This avoids two bad
 * cases: a hard word cap cuts the highlight mid-sentence ("...at all times,")
 * which looks broken; accumulating whole sentences greedily bleeds across a
 * section boundary (into a table/next heading) which pdf.js then can't match
 * contiguously, so nothing highlights at all. Finishing the current sentence
 * and stopping keeps the highlight clean and matchable. Returns null when
 * nothing usable remains.
 */
const HIGHLIGHT_SNIPPET_BASE_WORDS = 30;
const HIGHLIGHT_SNIPPET_HARD_WORDS = 80;
/**
 * Drop the heading breadcrumb Docling prepends to a chunk — the document title
 * and section path ("# <title>", "## CHAPTER – IV …") that precede the prose.
 * Those lines come from the outline and are never contiguous with the body in
 * the PDF's text layer, so a find window starting with them (as the 30-word one
 * always did) matches nothing and no highlight appears.
 *
 * Returns the original text when a chunk is nothing but headings (a
 * table-of-contents chunk), so the caller still has something to work with.
 */
function stripLeadingHeadings(raw: string): string {
    const lines = raw.split(/\r?\n/);
    let i = 0;
    const isSkippable = (line: string): boolean => {
        const t = line.trim();
        if (t.length === 0) return true;
        if (/^#{1,6}\s/.test(t)) return true; // markdown heading
        if (/^[-–—*_]{3,}$/.test(t)) return true; // horizontal rule
        // A line that is ENTIRELY bold/emphasis is a heading in disguise
        // ("**RESERVE BANK OF INDIA**"). A bold-PREFIXED paragraph
        // ("**26.** (1) An RE should…") is real prose — keep it.
        if (/^\*\*[^*]+\*\*$/.test(t)) return true;
        return false;
    };
    while (i < lines.length && isSkippable(lines[i]!)) i++;
    const body = lines.slice(i).join('\n').trim();
    return body.length > 0 ? body : raw;
}

function buildHighlightSnippet(raw: string | undefined | null): string | null {
    // Page marker FIRST: ingestion prepends it inline ("[Page 6] # Title…"), so
    // the heading test below only fires once it's gone.
    const withoutPageMarker = String(raw ?? '').replace(
        /^\[Pages?\s+\d+(?:[-,\s\d]*)?\]\s*/i,
        '',
    );
    const cleaned = stripLeadingHeadings(withoutPageMarker)
        .replace(/<[^>]+>/g, ' ')                      // strip HTML tags
        .replace(/&[a-z]+;|&#\d+;/gi, ' ')             // strip HTML entities
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')       // unwrap markdown links
        .replace(/[*_`~#>|]+/g, ' ')                   // strip markdown symbols
        .replace(/[-–—]{2,}/g, ' ')                    // strip markdown rules / dash runs (not in the PDF text layer)
        .replace(/\s+/g, ' ')                          // collapse whitespace
        .trim();
    if (cleaned.length === 0) return null;
    // Drop a leading single-char token (list-marker / table-cell residue).
    const tokens = cleaned.split(' ');
    while (tokens.length > 0 && tokens[0]!.length <= 1) tokens.shift();
    if (tokens.length === 0) return null;

    // Base window, then extend to the end of the sentence we landed in.
    const endsSentence = (w: string): boolean => /[.!?]["')\]]?$/.test(w);
    let end = Math.min(HIGHLIGHT_SNIPPET_BASE_WORDS, tokens.length);
    while (
        end < tokens.length &&
        end < HIGHLIGHT_SNIPPET_HARD_WORDS &&
        !endsSentence(tokens[end - 1]!)
    ) {
        end++;
    }
    const snippet = tokens.slice(0, end).join(' ');
    return snippet.length > 3 ? snippet : null;
}

/** What the two upload routes hand to storeUploads. */
type UploadInput = {
    params: { collectionId: string };
    body: { duplicateStrategy?: unknown; parentId?: unknown; sessionId?: unknown; paths?: unknown };
    user?: AuthenticatedUser | undefined;
    files?: Express.Multer.File[] | undefined;
};


/** A folder download's limits, the same as a zip upload's: above them it is refused (413) before streaming. */
const MAX_FOLDER_DOWNLOAD_FILES = 10_000;
const MAX_FOLDER_DOWNLOAD_BYTES = 500 * 1024 * 1024;
export class CollectionController {
    private collectionRepository: CollectionRepository;

    constructor() {
        this.collectionRepository = new CollectionRepository();
    }

/** POST /collections/:collectionId/upload (multipart `files`, up to 50; streamed to GCS by collectionUpload). */
uploadFiles = controller(api.collections.upload, { upload: collectionUpload.array('files', 50) }, (input) => this.storeUploads(input, false));

    /** POST /collections/:collectionId/brain-upload: files into the caller's own Brain, as the browser encrypted them (middleware brainUpload). */
    uploadToBrain = controller(api.collections.uploadToBrain, { upload: brainUpload, rateLimit: 'brainUpload' }, (input) => this.storeUploads(input, true));

    private async storeUploads(input: UploadInput, toBrain: boolean) {
        try {
            const { collectionId } = input.params;
            const user = input.user;

            if (!user) throw new ContractError(401, { error: 'Unauthorized' });
            if (!collectionId || typeof collectionId !== 'string' || collectionId.trim() === '') {
                throw new ContractError(400, { error: 'Collection ID is required' });
            }

            const { role } = await this.getCollectionOrRole(collectionId, user.id, user.workspaceId);
            if (!role) {
                throw new ContractError(403, { error: 'Forbidden: You do not have access to this collection' });
            }
            if (role === CollectionRole.VIEWER) {
                throw new ContractError(403, { error: 'Forbidden: You do not have edit access to this collection' });
            }

            if (!input.files || !Array.isArray(input.files) || input.files.length === 0) {
                throw new ContractError(400, { error: 'No files provided' });
            }

            const validatedData = uploadFilesSchema.parse({
                duplicateStrategy: input.body.duplicateStrategy || 'rename',
                parentId: input.body.parentId || null,
                sessionId: input.body.sessionId,
            });
            let paths: string[] = [];
            if (input.body.paths) {
                try {
                    paths = JSON.parse(input.body.paths as string);
                    if (!Array.isArray(paths)) paths = [];
                } catch {
                    logger.warn('Failed to parse paths, using empty array');
                }
            }

            const files = input.files;
            const results: any[] = [];
            const errors: any[] = [];

            // A Brain takes .txt and .md files of at most 1 MB, into sources/uploads only (brain-ingest-flow.md).
            const brainTarget = await brainUploadTarget(collectionId, validatedData.parentId);
            // Indexes of files not to store: in a Brain, anything that isn't a .txt/.md of at most 1 MB.
            const skipped = new Set<number>();
            // A Brain's files come only by its own route, where the browser encrypts them, and nothing else does.
            if (!!brainTarget !== toBrain) {
                await Promise.all(files.map((f) => storageService.deleteFile(f.path).catch(() => undefined)));
                throw new ContractError(400, { error: toBrain ? 'This is not your Brain' : 'Reload the page to add files to your Brain' });
            }
            if (brainTarget) {
                // The files were streamed to storage before this handler ran.
                if ('refused' in brainTarget) {
                    await Promise.all(files.map((f) => storageService.deleteFile(f.path).catch(() => undefined)));
                    throw new ContractError(400, { error: brainTarget.refused });
                }
                // Folders may be uploaded too: they land inside sources/uploads (ensureFolderPath below).
                // The allowed files go in; the rest are dropped and reported, so one stray file doesn't block the batch.
                const problems = files.map((f) => uploadProblem(f.originalname, f.size));
                problems.forEach((problem, i) => {
                    if (!problem) return;
                    skipped.add(i);
                    errors.push({ fileName: files[i].originalname, error: problem });
                });
                await Promise.all([...skipped].map((i) => storageService.deleteFile(files[i].path).catch(() => undefined)));
                if (skipped.size === files.length) throw new ContractError(400, { error: problems[0]! });
            }

            logger.info(`[UPLOAD] Starting upload of ${files.length} files to collection ${collectionId}`);

            // parentFolderId: the immediate folder to upload into (defaults to root collection)
            const baseParentFolderId =
                brainTarget && 'folderId' in brainTarget ? brainTarget.folderId : (validatedData.parentId ?? collectionId);

            for (let i = 0; i < files.length; i++) {
                if (skipped.has(i)) continue;
                const file = files[i];
                const filePath = paths[i] || '';

                try {
                    // Never in a Brain: its files are checked by name and size, and a part's type is whatever the sender says.
                    if (!brainTarget && this.isZipFile(file)) {
                        const strategyMap: Record<string, DuplicateStrategy> = {
                            skip: DuplicateStrategy.SKIP,
                            rename: DuplicateStrategy.RENAME,
                            overwrite: DuplicateStrategy.OVERWRITE,
                        };
                        const duplicateStrategy = strategyMap[validatedData.duplicateStrategy] || DuplicateStrategy.RENAME;
                        try {
                            await this.processZipFile(
                                file.path, file.originalname, collectionId, baseParentFolderId,
                                { id: user.id, email: user.email, workspaceId: user.workspaceId },
                                duplicateStrategy, results, errors
                            );
                        } finally {
                            // ZIP was streamed to GCS as a staging file; delete it after extraction
                            await storageService.deleteFile(file.path).catch((err: unknown) =>
                                logger.warn('[UPLOAD] Failed to delete staged ZIP from GCS', {
                                    path: file.path,
                                    error: err instanceof Error ? err.message : String(err),
                                })
                            );
                        }
                        continue;
                    }

                    const mimeType = file.mimetype;

                    // Resolve folder for this file
                    let parentFolderId = baseParentFolderId;
                    if (filePath) {
                        parentFolderId = await this.ensureFolderPath(
                            collectionId, filePath, baseParentFolderId, user.id
                        );
                    }

                    // Duplicate checking
                    let finalFileName = file.originalname;
                    const existingItem = await this.collectionRepository.findItemByPath(parentFolderId, file.originalname);

                    if (existingItem) {
                        if (validatedData.duplicateStrategy === DuplicateStrategy.SKIP) {
                            // File was already streamed to GCS; clean it up
                            await storageService.deleteFile(file.path).catch((err: unknown) =>
                                logger.warn('[UPLOAD] Failed to delete skipped duplicate from GCS', {
                                    path: file.path,
                                    error: err instanceof Error ? err.message : String(err),
                                })
                            );
                            results.push({ fileName: file.originalname, status: 'skipped', reason: 'duplicate' });
                            continue;
                        } else if (validatedData.duplicateStrategy === DuplicateStrategy.RENAME) {
                            const siblings = await this.collectionRepository.findItemsByCollectionAndParentId(parentFolderId);
                            finalFileName = this.generateUniqueName(file.originalname, siblings.map(s => s.name));
                        } else if (validatedData.duplicateStrategy === DuplicateStrategy.OVERWRITE) {
                            await this.collectionRepository.softDeleteItem(existingItem.id);
                        }
                    }

                    // File is already in GCS (uploaded by streaming middleware)
                    const storageKey = file.path;

                    const item = await this.collectionRepository.createFileItem({
                        rootCollectionId: collectionId,
                        collectionId: parentFolderId,
                        name: finalFileName,
                        storageKey,
                        mimeType,
                        fileSize: file.size,
                        ownerId: user.id,
                        workspaceId: user.workspaceId,
                        ingestionStatus: IngestionStatus.PENDING,
                    });

                    await vespaQueue.addJob({ schema: 'file', docId: item.fileId, jobType: 'feed', userId: user.id, app: SubApp.COLLECTIONS });

                    logger.info(`[UPLOAD] Successfully uploaded: ${finalFileName} (ID: ${item.id})`);
                    results.push({ fileName: finalFileName, itemId: item.id, status: 'success', size: file.size, mimeType });
                } catch (error) {
                    logger.error(`[UPLOAD] Failed to upload ${file.originalname}:`, error);
                    errors.push({ fileName: file.originalname, error: error instanceof Error ? error.message : 'Unknown error' });
                }
            }

            const summary = {
                success: errors.length === 0,
                uploaded: results.length,
                failed: errors.length,
                results,
                errors: errors.length > 0 ? errors : undefined,
            };
            // Every file failed: the same summary, as a 500 (a refusal body without `error`).
            if (errors.length === files.length) {
                throw new ContractError(500, summary as unknown as ConstructorParameters<typeof ContractError>[1]);
            }
            return summary;
        } catch (error) {
            if (error instanceof z.ZodError) {
                throw new ContractError(400, { error: 'Validation failed', details: error.issues });
            }
            throw internal(error, '[UPLOAD] Error in uploadFiles:');
        }
    }

    /**
     * POST /api/collections/:collectionId/upload-drive-link
     *
     * Imports a Google Drive file OR folder into the collection using the user's
     * connected Drive OAuth token (drive.readonly). Downloads bytes server-side via
     * the Drive API, stores them, and enqueues ingestion — identical to a normal
     * upload from that point on. Folders are imported recursively, recreating their
     * structure. Requires a connected Drive; responds needsDriveAuth otherwise.
     */
    uploadFromDriveLink = controller(api.collections.uploadDriveLink, async (input, reply) => {
        try {
            const { collectionId } = input.params;
            const user = input.user;

            if (!user) throw new ContractError(401, { error: 'Unauthorized' });
            if (!collectionId || typeof collectionId !== 'string' || collectionId.trim() === '') {
                throw new ContractError(400, { error: 'Collection ID is required' });
            }

            const { role } = await this.getCollectionOrRole(collectionId, user.id, user.workspaceId);
            if (!role) {
                throw new ContractError(403, { error: 'Forbidden: You do not have access to this collection' });
            }
            if (role === CollectionRole.VIEWER) {
                throw new ContractError(403, { error: 'Forbidden: You do not have edit access to this collection' });
            }

            const driveUrl = z.string().min(1).parse(input.body?.driveUrl);
            const validated = uploadFilesSchema.parse({
                duplicateStrategy: input.body.duplicateStrategy || 'rename',
                parentId: input.body.parentId || null,
                sessionId: input.body.sessionId,
            });

            // A Brain takes only what the person uploads (.txt/.md into sources/uploads) and their calls: no Drive import.
            if (await brainUploadTarget(collectionId, validated.parentId)) {
                throw new ContractError(400, { error: 'Google Drive files can\'t be imported into your Brain. Upload .txt or .md files instead.' });
            }

            // Imports are OAuth-only: the user must have connected Google Drive so we
            // can read the file as them. No token → prompt the UI to connect.
            const driveToken = await getDriveAccessToken(user.id);
            if (!driveToken) {
                throw new ContractError(400, {
                    error: 'Connect Google Drive to import files.',
                    needsDriveAuth: true,
                });
            }

            const target = parseDriveTarget(driveUrl);
            let workList: DriveFile[];
            if (target.kind === 'folder') {
                // Probe the folder first: files.list returns an empty set (not an error)
                // for a folder we can't read, which would silently import nothing;
                // files.get 404s, surfacing DriveNotAccessibleError instead of "0 imported".
                await getMetadata(target.id, driveToken);
                workList = await listFolderRecursive(target.id, driveToken);
            } else {
                workList = [await getMetadata(target.id, driveToken)];
            }

            const baseParentFolderId = validated.parentId ?? collectionId;

            if (workList.length === 0) {
                return { sessionId: null, total: 0, files: [] };
            }

            // The download loop moves to the background worker so a big folder never
            // blocks (or times out) this request. We list synchronously (fast, and it
            // surfaces access errors early), then hand off and let the client poll.
            const sessionId = randomUUID();
            if (!(await claimDriveImport(user.id, sessionId))) {
                throw new ContractError(409, { error: 'A Google Drive import is already running. Wait for it to finish.' });
            }
            const jobData = {
                collectionId,
                baseParentFolderId,
                files: workList,
                userId: user.id,
                workspaceId: user.workspaceId,
                sessionId,
                duplicateStrategy: validated.duplicateStrategy,
            };
            try {
                await writeDriveImportProgress(sessionId, {
                    collectionId,
                    userId: user.id,
                    total: workList.length,
                    processed: 0,
                    done: false,
                    files: workList.map(f => ({ name: f.name, status: 'pending' as const })),
                });
                if (config.enableDriveImportWorker) {
                    // Dedicated worker (worker.ts) picks the job up and downloads off-process.
                    await enqueueDriveImport(jobData);
                } else {
                    // Fallback: no worker running — download in this (API) process. Still
                    // fire-and-forget + Redis progress, so the client polls the same way.
                    void processDriveImportJob(jobData).catch(err =>
                        logger.error('[DRIVE_IMPORT] In-process import failed', err),
                    );
                }
            } catch (error) {
                await releaseDriveImport(user.id, sessionId);
                throw error;
            }

            reply.status(202);
            return {
                sessionId,
                total: workList.length,
                files: workList.map(f => ({ name: f.name })),
            };
        } catch (error) {
            if (error instanceof z.ZodError) {
                throw new ContractError(400, { error: 'Validation failed', details: error.issues });
            }
            if (error instanceof DriveRateLimitedError) {
                throw new ContractError(429, { error: error.message });
            }
            if (error instanceof DriveUnauthorizedError) {
                // Connected token was rejected (revoked/expired). Clear the stale row
                // so the DB matches Google, and prompt a reconnect.
                if (input.user) await clearDriveCredentials(input.user.id);
                throw new ContractError(400, { error: error.message, needsDriveAuth: true });
            }
            if (error instanceof DriveNotAccessibleError) {
                // Connected, but the account can't see this file (wrong account / no
                // access). Not a reconnect case — just surface the error.
                throw new ContractError(400, { error: error.message });
            }
            if (error instanceof DriveInvalidLinkError) {
                throw new ContractError(400, { error: error.message });
            }
            throw internal(error, '[DRIVE_IMPORT] Error in uploadFromDriveLink:');
        }
    });

    /**
     * GET /api/collections/:collectionId/drive-import/:sessionId
     *
     * Poll the progress of a background Drive import started by uploadFromDriveLink.
     * The client polls this to fill the upload card live and know when it's done.
     */
    getDriveImportStatus = controller(api.collections.driveImportStatus, async (input) => {
        const user = input.user;
        if (!user) throw new ContractError(401, { error: 'Unauthorized' });
        const { sessionId } = input.params;
        if (!sessionId) throw new ContractError(400, { error: 'sessionId is required' });

        const progress = await readDriveImportProgress(sessionId);
        // Scope to the owner so one user can't read another's import session.
        if (!progress || progress.userId !== user.id) {
            throw new ContractError(404, { error: 'Unknown or expired import session' });
        }
        return progress;
    });

    /**
     * Check user role on a root collection (collectionId must be a root Collection.id).
     *
     * Delegates to services/collectionAccess.resolveCollectionAccess so that owner,
     * direct user permission, group-membership permission, and public-fallback are
     * all evaluated in one place. The earlier inline check honoured direct user
     * perms only — group-granted access was silently denied.
     */
    private async getCollectionOrRole(
        collectionId: string,
        userId: string,
        workspaceId: string
    ): Promise<{ role: CollectionRole | null; collection: ({ permissions: CollectionPermission[] } & DbCollection) | null }> {
        const collection = await this.collectionRepository.findCollectionByIdWithPermissions(collectionId);
        if (!collection) return { role: null, collection: null };

        if (collection.workspaceId !== workspaceId) return { role: null, collection: null };

        const { role } = await resolveCollectionAccess(userId, collection);
        return { role, collection };
    }

    /**
     * GET /api/collections/accessible
     *
     * List every root collection the requesting user can access (owner, direct
     * permission, group permission, or public). When ?includeItems=1, expand
     * each root into its full sub-folder + file tree so the claw KB picker can
     * render a per-file selector.
     */
    listAccessibleCollections = controller(api.collections.accessible, async ({ user, query }) => this.accessibleFor(user, query));

    /**
     * The tree behind GET /api/collections/accessible and Claw's copy, GET
     * /api/collections/claw/accessible (there `user` is the agent's bot): what `user` can access.
     */
    async accessibleFor(
        user: AuthenticatedUser | undefined,
        query: { includeItems?: unknown; scopeType?: unknown; scopeId?: unknown },
    ) {
        try {
            if (!user) throw new ContractError(401, { error: 'Unauthorized' });

            const includeItems = query.includeItems === '1' || query.includeItems === 'true';
            const scopeType = typeof query.scopeType === 'string' ? query.scopeType : undefined;
            const scopeId = typeof query.scopeId === 'string' ? query.scopeId : undefined;

            const roots = await listAccessibleRootCollections(user.id, user.workspaceId, { scopeType, scopeId });
            const collections = includeItems ? await expandCollectionTrees(roots) : roots;

            return { success: true as const, collections };
        } catch (error) {
            throw internal(error, 'Error listing accessible collections:');
        }
    }

    /**
     * Ensure all folders in a path exist under the given base folder, creating them if needed.
     * Returns the ID of the deepest folder.
     */
    private async ensureFolderPath(
        collectionId: string,
        filePath: string,
        baseParentFolderId: string,
        ownerId: string
    ): Promise<string> {
        if (!filePath || filePath === '/') return baseParentFolderId;

        const collection = await this.collectionRepository.findCollectionById(collectionId);
        if (!collection) return baseParentFolderId;

        const parts = filePath.split('/').filter(p => p.trim() !== '');
        if (parts.length === 0) return baseParentFolderId;

        let currentFolderId = baseParentFolderId;

        for (const folderName of parts) {
            const existing = await this.collectionRepository.findFolderByName(currentFolderId, folderName);
            if (existing) {
                currentFolderId = existing.id;
            } else {
                // A new folder takes its parent folder's scope (as createFolder does), so a folder
                // uploaded into a Brain's sources/uploads stays a Brain source folder.
                const parent = await this.collectionRepository.findCollectionById(currentFolderId);
                const newFolder = await this.collectionRepository.createFolder({
                    parentFolderId: currentFolderId,
                    name: folderName,
                    ownerId,
                    scopeType: parent?.scopeType ?? collection.scopeType,
                    scopeId: parent?.scopeId ?? collection.scopeId,
                });
                currentFolderId = newFolder.id;
                logger.info(`[UPLOAD] Auto-created folder: ${folderName}`);
                // Folders are `collections` rows (structural), not `collection_items`
                // file documents — so they are NOT indexed in Vespa. Enqueuing a folder
                // as a `file` feed job made the mapper look it up by fileId, always miss,
                // and log "Data not found for file/<id>". Files inside are fed on their own.
            }
        }

        return currentFolderId;
    }

    private generateUniqueName(filename: string, existingNames: string[]): string {
        const existing = new Set(existingNames);
        if (!existing.has(filename)) return filename;
        const lastDot = filename.lastIndexOf('.');
        const base = lastDot !== -1 ? filename.slice(0, lastDot) : filename;
        const ext = lastDot !== -1 ? filename.slice(lastDot) : '';
        let counter = 1;
        let candidate = `${base} (${counter})${ext}`;
        while (existing.has(candidate)) { counter += 1; candidate = `${base} (${counter})${ext}`; }
        return candidate;
    }

    private isZipFile(file: Express.Multer.File): boolean {
        const zipMimeTypes = ['application/zip', 'application/x-zip-compressed', 'application/x-zip', 'multipart/x-zip'];
        return zipMimeTypes.includes(file.mimetype) || file.originalname.toLowerCase().endsWith('.zip');
    }

    private sanitizeFilePath(filePath: string): string {
        let sanitized = filePath.replace(/\.\.[\\/]/g, '');
        sanitized = sanitized.replace(/^[\\/]+/, '');
        sanitized = sanitized.replace(/\\/g, '/');
        return sanitized;
    }

    private async processZipFile(
        zipGcsPath: string,
        zipOriginalName: string,
        collectionId: string,
        baseParentFolderId: string,
        user: { id: string; email: string; workspaceId: string },
        duplicateStrategy: DuplicateStrategy,
        results: any[],
        errors: any[]
    ): Promise<void> {
        const MAX_FILES_IN_ZIP = 10000;
        const MAX_TOTAL_SIZE_BYTES = 500 * 1024 * 1024;

        logger.info(`[ZIP] Starting extraction of ZIP file: ${zipOriginalName}`);
        let fileCount = 0;
        let totalExtractedSize = 0;

        try {
            const gcsStream = await storageService.createReadStream(zipGcsPath);
            const directory = gcsStream.pipe(unzipper.Parse({ forceStream: true }));

            for await (const entry of directory) {
                const entryPath = entry.path;
                const entryType = entry.type;

                if (entryType === 'Directory') { entry.autodrain(); continue; }

                fileCount++;
                if (fileCount > MAX_FILES_IN_ZIP) {
                    entry.autodrain();
                    errors.push({ fileName: zipOriginalName, error: `ZIP contains too many files. Maximum: ${MAX_FILES_IN_ZIP}` });
                    return;
                }

                const sanitizedPath = this.sanitizeFilePath(entryPath);
                const fileName = sanitizedPath.split('/').pop() || sanitizedPath;

                if (!fileValidationService.isFileTypeAllowed('application/octet-stream', fileName)) {
                    entry.autodrain();
                    errors.push({ fileName: `${zipOriginalName}/${fileName}`, error: 'Dangerous file type blocked' });
                    continue;
                }

                // The size is counted while the entry unpacks, so one past the limit is never held whole.
                const chunks: Buffer[] = [];
                const withinLimit = await new Promise<boolean>((resolve, reject) => {
                    entry.on('data', (chunk: Buffer) => {
                        totalExtractedSize += chunk.length;
                        if (totalExtractedSize > MAX_TOTAL_SIZE_BYTES) {
                            chunks.length = 0;
                            // Stopping an entry midway makes the parser emit an error once nobody reads it.
                            directory.on('error', () => undefined);
                            (gcsStream as Readable).destroy();
                            entry.destroy();
                            resolve(false);
                            return;
                        }
                        chunks.push(chunk);
                    });
                    entry.on('end', () => resolve(true));
                    entry.on('error', (err: Error) => reject(err));
                });
                if (!withinLimit) {
                    errors.push({ fileName: zipOriginalName, error: 'Total extracted size exceeds 500MB limit' });
                    return;
                }

                const fileBuffer = Buffer.concat(chunks);

                try {
                    const result = await this.processSingleFile(
                        fileBuffer, fileName, sanitizedPath, fileBuffer.length,
                        collectionId, baseParentFolderId, user, duplicateStrategy
                    );
                    if (result) results.push(result);
                } catch (error) {
                    logger.error(`[ZIP] Failed to process file ${fileName} from ZIP:`, error);
                    errors.push({ fileName: `${zipOriginalName}/${fileName}`, error: error instanceof Error ? error.message : 'Unknown error' });
                }
            }
            logger.info(`[ZIP] Successfully extracted ${fileCount} files from ${zipOriginalName}`);
        } catch (error) {
            logger.error(`[ZIP] Error processing ZIP file ${zipOriginalName}:`, error);
            errors.push({ fileName: zipOriginalName, error: error instanceof Error ? error.message : 'Failed to process ZIP file' });
        }
    }

    private async processSingleFile(
        fileBuffer: Buffer,
        originalName: string,
        filePath: string,
        fileSize: number,
        collectionId: string,
        baseParentFolderId: string,
        user: { id: string; email: string; workspaceId: string },
        duplicateStrategy: DuplicateStrategy
    ): Promise<{ fileName: string; itemId: string; status: string; size: number; mimeType: string } | null> {
        const validation = await fileValidationService.validateFile({
            buffer: fileBuffer,
            originalName,
            mimeType: 'application/octet-stream',
            size: fileSize,
        });
        if (!validation.isValid) throw new Error(validation.errors.join(', '));
        const mimeType = 'application/octet-stream';

        let parentFolderId = baseParentFolderId;
        const pathDir = filePath.includes('/') ? filePath.substring(0, filePath.lastIndexOf('/')) : '';
        if (pathDir) {
            parentFolderId = await this.ensureFolderPath(collectionId, pathDir, baseParentFolderId, user.id);
        }

        let finalFileName = originalName;
        const existingItem = await this.collectionRepository.findItemByPath(parentFolderId, originalName);

        if (existingItem) {
            if (duplicateStrategy === DuplicateStrategy.SKIP) return null;
            if (duplicateStrategy === DuplicateStrategy.RENAME) {
                const siblings = await this.collectionRepository.findItemsByCollectionAndParentId(parentFolderId);
                finalFileName = this.generateUniqueName(originalName, siblings.map(s => s.name));
            } else if (duplicateStrategy === DuplicateStrategy.OVERWRITE) {
                await this.collectionRepository.softDeleteItem(existingItem.id);
            }
        }

        const result = await storageService.uploadFile(fileBuffer, {
            filename: finalFileName,
            contentType: mimeType,
            scopeType: 'collection',
            scopeId: collectionId,
        });
        const storageKey = result.path;

        const item = await this.collectionRepository.createFileItem({
            rootCollectionId: collectionId,
            collectionId: parentFolderId,
            name: finalFileName,
            storageKey,
            mimeType,
            fileSize,
            ownerId: user.id,
            workspaceId: user.workspaceId,
            ingestionStatus: IngestionStatus.PENDING,
        });

        await vespaQueue.addJob({ schema: 'file', docId: item.fileId, jobType: 'feed', userId: user.id, app: SubApp.COLLECTIONS });
        logger.info(`[UPLOAD] Successfully uploaded: ${finalFileName} (ID: ${item.id})`);

        return { fileName: finalFileName, itemId: item.id, status: 'success', size: fileSize, mimeType };
    }

    /**
     * GET /collections/items/:itemId/download-folder: the folder as a zip, streamed as the
     * archive is built (the archiver stream is the answer; the framework pipes it to the client).
     */
    downloadFolder = controller(api.collections.items.downloadFolder, { rateLimit: 'folderDownload' }, async (input, reply) => {
        try {
            const { itemId } = input.params;
            const user = input.user;

            if (!user) throw new ContractError(401, { error: 'Unauthorized' });
            if (!itemId || typeof itemId !== 'string' || itemId.trim() === '') {
                throw new ContractError(400, { error: 'Item ID is required' });
            }

            const folder = await this.collectionRepository.findFolderById(itemId.trim());
            if (!folder) throw new ContractError(404, { error: 'Folder not found' });

            const rootCollectionId = folder.rootCollectionId ?? folder.id;
            const { role } = await this.getCollectionOrRole(rootCollectionId, user.id, user.workspaceId);
            if (!role) {
                throw new ContractError(403, { error: 'Forbidden: You do not have access to this collection' });
            }

            const files = await this.collectionRepository.findAllFilesInFolderRecursively(itemId.trim(), user.workspaceId);
            // Refused before anything is streamed, so the caller gets a JSON error.
            const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
            if (files.length > MAX_FOLDER_DOWNLOAD_FILES || totalBytes > MAX_FOLDER_DOWNLOAD_BYTES) {
                throw new ContractError(413, { error: 'Folder is too large to download as a zip (max 10,000 files / 500 MB).' });
            }

            reply.header('Content-Type', 'application/zip');
            reply.header('Content-Disposition', attachmentDisposition(`${folder.name}.zip`));

            const archive = archiver('zip', { zlib: { level: 6 } });
            // Streaming has begun by the time the archiver can fail: the framework's pipe ends the response.
            archive.on('error', (err) => {
                logger.error('Archiver error:', err);
            });

            // Not awaited: each file's stream is opened only when the archive reaches it (not all at once), and
            // finalize resolves once the archive has been read out, which the framework does only after this returns.
            void (async () => {
                for (const file of files) {
                    // The client went away: the framework's pipeline destroyed the archive.
                    if (archive.destroyed) return;
                    try {
                        const stream = await storageService.createReadStream(file.storageKey);
                        const written = new Promise<void>((resolve) => {
                            const done = () => {
                                archive.off('entry', done);
                                archive.off('error', done);
                                archive.off('close', done);
                                resolve();
                            };
                            archive.on('entry', done);
                            archive.on('error', done);
                            archive.on('close', done);
                        });
                        archive.append(stream as unknown as Parameters<typeof archive.append>[0], { name: file.relativePath });
                        await written;
                        if (archive.destroyed) (stream as { destroy?: () => void }).destroy?.();
                    } catch (error) {
                        logger.error(`Failed to add file ${file.name} to archive:`, error);
                    }
                }
                await archive.finalize();
            })().then(
                () => logger.info(`📦 [DOWNLOAD] Folder "${folder.name}" (${files.length} files) downloaded by user ${user.id}`),
                (err: unknown) => logger.error('Error downloading folder:', err),
            );
            return fileAnswer(archive);
        } catch (error) {
            throw internal(error, 'Error downloading folder:');
        }
    });

    downloadFile = controller(api.collections.items.download, async ({ user, params }, reply) => this.latestItemFile(user, params.itemId, reply));

    /**
     * A file's latest version, as an attachment, when `user` can access its root collection:
     * GET /api/collections/items/:itemId/download and Claw's copy, GET
     * /api/collections/claw/items/:itemId/download (there `user` is the agent's bot).
     */
    async latestItemFile(user: AuthenticatedUser | undefined, itemId: string, reply: Reply) {
        try {
            if (!user) throw new ContractError(401, { error: 'Unauthorized' });
            if (!itemId || typeof itemId !== 'string' || itemId.trim() === '') {
                throw new ContractError(400, { error: 'Item ID is required' });
            }

            const file = await this.collectionRepository.findItemById(itemId.trim());
            if (!file) throw new ContractError(404, { error: 'File not found' });

            // Version rows are not directly downloadable via this endpoint
            if (!file.isLatest) {
                throw new ContractError(400, { error: 'Use the version download endpoint for historical versions' });
            }

            if (!file.attachment?.url) {
                logger.error(`File item ${itemId} has no storage key`);
                throw new ContractError(500, { error: 'File storage path missing' });
            }

            const { role } = await this.getCollectionOrRole(file.rootCollectionId, user.id, user.workspaceId);
            if (!role) {
                throw new ContractError(403, { error: 'Forbidden: You do not have access to this collection' });
            }

            reply.header('Content-Type', file.attachment?.mimetype || 'application/octet-stream');
            reply.header('Content-Disposition', attachmentDisposition(file.name));

            const stream = await storageService.createReadStream(file.attachment!.url);
            stream.on('error', (err) => {
                logger.error(`Error streaming file ${itemId}:`, err);
            });

            logger.info(`📄 [DOWNLOAD] File "${file.name}" downloaded by user ${user.id}`);
            return fileAnswer(stream as Readable);
        } catch (error) {
            throw internal(error, 'Error downloading file:');
        }
    }

    /**
     * Returns a plain-text snippet + page number for one chunk of a file, used
     * to highlight the cited passage inside the PDF viewer. The dashboard calls
     * this with the citation deep-link's `?chunkIndex=K` (0-based), then feeds
     * `chunkText` to pdf.js's find controller which highlights the matching run
     * in the PDF's own text layer (no precomputed bboxes). Returns
     * `chunkText: null` when the chunk is missing / has no usable text, so the
     * viewer degrades to a page-only jump.
     */
    getFileChunk = controller(api.collections.items.chunk, async (input) => {
        try {
            const { itemId } = input.params;
            const user = input.user;

            if (!user) throw new ContractError(401, { error: 'Unauthorized' });
            if (!itemId || typeof itemId !== 'string' || itemId.trim() === '') {
                throw new ContractError(400, { error: 'Item ID is required' });
            }
            const index = Number(input.query.index);
            if (!Number.isInteger(index) || index < 0) {
                throw new ContractError(400, { error: 'A non-negative chunk index is required' });
            }

            const file = await this.collectionRepository.findItemById(itemId.trim());
            if (!file) throw new ContractError(404, { error: 'File not found' });

            const { role } = await this.getCollectionOrRole(file.rootCollectionId, user.id, user.workspaceId);
            if (!role) {
                throw new ContractError(403, { error: 'Forbidden: You do not have access to this collection' });
            }

            // The stable file UUID is the Vespa docId.
            const rawDoc = await orchestratorWrites.getDocument(file.fileId, fileSchema);
            const fields = (rawDoc as { fields?: VespaFileDocument } | null)?.fields;
            const chunks: string[] = fields?.chunks || [];
            const chunksMap: VespaChunkMeta[] = fields?.chunks_map || [];

            if (index >= chunks.length) {
                return { chunkText: null, pageNumber: null, pages: [] };
            }

            const chunkText = buildHighlightSnippet(chunks[index]);
            const pages = Array.isArray(chunksMap[index]?.page_numbers)
                ? chunksMap[index]!.page_numbers
                : [];
            const pageNumber = pages.length > 0 ? pages[0]! : null;

            return { chunkText, pageNumber, pages };
        } catch (error) {
            throw internal(error, 'Error resolving file chunk:');
        }
    });

    /**
     * Returns the raw Vespa fields for a collection file, so the dashboard file
     * viewer can inspect chunks/chunks_map exactly as the search tools see them.
     */
    getFileVespaDocument = controller(api.collections.items.vespaDoc, async (input) => {
        try {
            const { itemId } = input.params;
            const user = input.user;

            if (!user) throw new ContractError(401, { error: 'Unauthorized' });
            if (!itemId || typeof itemId !== 'string' || itemId.trim() === '') {
                throw new ContractError(400, { error: 'Item ID is required' });
            }

            const file = await this.collectionRepository.findItemById(itemId.trim());
            if (!file) throw new ContractError(404, { error: 'File not found' });

            const { role } = await this.getCollectionOrRole(file.rootCollectionId, user.id, user.workspaceId);
            if (!role) {
                throw new ContractError(403, { error: 'Forbidden: You do not have access to this collection' });
            }

            const rawDoc = await orchestratorWrites.getDocument(file.fileId, fileSchema);
            const fields = ((rawDoc as { fields?: Record<string, unknown> } | null)?.fields) ?? {};

            return {
                docId: file.fileId,
                itemId: file.id,
                collectionId: file.rootCollectionId,
                name: file.name,
                fields,
            };
        } catch (error) {
            throw internal(error, 'Error resolving file Vespa document:');
        }
    });

    searchItems = controller(api.collections.search, ({ params, query, user }) => this.searchIn(params.collectionId, query.query, user));

    searchItemsByBody = controller(api.collections.searchByBody, ({ params, body, user }) => this.searchIn(params.collectionId, body.query, user));

    private async searchIn(collectionId: string, query: unknown, user: AuthenticatedUser | undefined) {
        try {
            if (!user) throw new ContractError(401, { error: 'Unauthorized' });
            if (!collectionId || typeof collectionId !== 'string' || collectionId.trim() === '') {
                throw new ContractError(400, { error: 'Collection ID is required' });
            }

            const { role } = await this.getCollectionOrRole(collectionId, user.id, user.workspaceId);
            if (!role) {
                throw new ContractError(403, { error: 'Forbidden: You do not have access to this collection' });
            }

            const searchQuery = (query as string) || '';
            if (!searchQuery.trim()) {
                throw new ContractError(400, { error: 'Search query is required' });
            }

            const items = await this.collectionRepository.searchItemsByCollectionId(collectionId.trim(), searchQuery.trim());
            return {
                success: true as const,
                items: items.map(item => ({ ...item, fileSize: item.fileSize?.toString() ?? null })),
                query: searchQuery.trim(),
            };
        } catch (error) {
            throw internal(error, 'Error searching items:');
        }
    }

    // ── Version history endpoints ──────────────────────────────────────────

    /** POST /collections/items/:itemId/versions (multipart, one `file`; streamed to GCS by versionUpload). */
    uploadNewVersion = controller(api.collections.items.versions.upload, { upload: versionUpload.single('file') }, async (input) => {
        try {
            const user = input.user;
            if (!user) throw new ContractError(401, { error: 'Unauthorized' });

            const { itemId } = input.params;
            if (!itemId) throw new ContractError(400, { error: 'itemId is required' });

            const item = await this.collectionRepository.findItemById(itemId);
            if (!item) throw new ContractError(404, { error: 'Item not found' });
            if (!item.isLatest) throw new ContractError(400, { error: 'Item is a historical version' });

            const { role } = await this.getCollectionOrRole(item.rootCollectionId, user.id, user.workspaceId);
            if (!role || role === CollectionRole.VIEWER) {
                throw new ContractError(403, { error: 'Forbidden: Only editors and owners can replace files' });
            }

            const file = input.files?.[0];
            if (!file) throw new ContractError(400, { error: 'No file provided' });

            // This route's files are not encrypted by the browser, so nothing in a Brain is replaced through it.
            if (await brainLocationOf(item)) {
                await storageService.deleteFile(file.path).catch(() => undefined);
                throw new ContractError(400, { error: 'Files in your Brain can\'t be replaced here: upload the new one to your Brain' });
            }

            // File is already in GCS (streamed by versionUpload middleware)
            const newItem = await this.collectionRepository.createItemVersion({
                currentItemId: item.id,
                storageKey: file.path,
                mimeType: file.mimetype,
                fileSize: BigInt(file.size),
                uploadedById: user.id,
                workspaceId: user.workspaceId,
                ingestionStatus: IngestionStatus.PENDING,
            });

            // Same fileId — feed overwrites the Vespa doc in-place with new version's content
            await vespaQueue.addJob({ schema: 'file', docId: newItem.fileId, jobType: 'feed', userId: user.id, app: SubApp.COLLECTIONS });

            logger.info(`[VERSION] Uploaded version ${newItem.versionNumber} for item ${itemId} by ${user.email}`);
            return { success: true as const, versionNumber: newItem.versionNumber };
        } catch (error) {
            throw internal(error, 'Error uploading new version:');
        }
    });

    getItemVersions = controller(api.collections.items.versions.list, async (input) => {
        try {
            const user = input.user;
            if (!user) throw new ContractError(401, { error: 'Unauthorized' });

            const { itemId } = input.params;
            if (!itemId) throw new ContractError(400, { error: 'itemId is required' });

            const item = await this.collectionRepository.findItemById(itemId);
            if (!item) throw new ContractError(404, { error: 'Item not found' });

            const { role } = await this.getCollectionOrRole(item.rootCollectionId, user.id, user.workspaceId);
            if (!role) throw new ContractError(403, { error: 'Forbidden' });

            const allVersions = await this.collectionRepository.findItemVersions(item.fileId);

            const versions = allVersions.map(v => ({
                id: v.id,
                fileId: v.fileId,
                versionNumber: v.versionNumber,
                mimeType: v.attachment?.mimetype ?? null,
                fileSize: v.attachment?.size != null ? String(v.attachment.size) : null,
                uploadedById: v.uploadedById,
                createdAt: v.createdAt.toISOString(),
                isCurrent: v.isLatest,
            }));

            return { success: true as const, versions };
        } catch (error) {
            throw internal(error, 'Error getting item versions:');
        }
    });

    restoreItemVersion = controller(api.collections.items.versions.restore, async (input) => {
        try {
            const user = input.user;
            if (!user) throw new ContractError(401, { error: 'Unauthorized' });

            const { itemId, versionId } = input.params;
            if (!itemId || !versionId) throw new ContractError(400, { error: 'itemId and versionId are required' });

            // itemId here is the current latest row's id
            const item = await this.collectionRepository.findItemById(itemId);
            if (!item || !item.isLatest) throw new ContractError(404, { error: 'Item not found' });

            const version = await this.collectionRepository.findItemVersionById(versionId);
            if (!version || version.fileId !== item.fileId || version.isLatest) {
                throw new ContractError(404, { error: 'Version not found' });
            }

            const { role } = await this.getCollectionOrRole(item.rootCollectionId, user.id, user.workspaceId);
            if (!role || role === CollectionRole.VIEWER) {
                throw new ContractError(403, { error: 'Forbidden: Only editors and owners can restore versions' });
            }
            // A Brain's pages are written only by its build, and a source is known by its version: an old one never comes back.
            if (await brainLocationOf(item)) {
                throw new ContractError(400, { error: 'Files in your Brain can\'t go back to an older version. Upload the file again instead.' });
            }

            const restored = await this.collectionRepository.restoreItemVersion(item.id, versionId);

            // Same fileId — feed overwrites the Vespa doc in-place with the restored version's content
            await vespaQueue.addJob({ schema: 'file', docId: restored.fileId, jobType: 'feed', userId: user.id, app: SubApp.COLLECTIONS });

            logger.info(`[VERSION] Restored item ${item.fileId} to version ${restored.versionNumber} by ${user.email}`);
            return { success: true as const, versionNumber: restored.versionNumber };
        } catch (error) {
            throw internal(error, 'Error restoring item version:');
        }
    });

    downloadItemVersion = controller(api.collections.items.versions.download, async (input, reply) => {
        try {
            const user = input.user;
            if (!user) throw new ContractError(401, { error: 'Unauthorized' });

            const { itemId, versionId } = input.params;
            if (!itemId || !versionId) throw new ContractError(400, { error: 'itemId and versionId are required' });

            const item = await this.collectionRepository.findItemById(itemId);
            if (!item) throw new ContractError(404, { error: 'Item not found' });

            const version = await this.collectionRepository.findItemVersionById(versionId);
            if (!version || version.fileId !== item.fileId) throw new ContractError(404, { error: 'Version not found' });

            const { role } = await this.getCollectionOrRole(item.rootCollectionId, user.id, user.workspaceId);
            if (!role) throw new ContractError(403, { error: 'Forbidden' });

            if (!version.attachment?.url || !version.attachment?.mimetype) {
                throw new ContractError(500, { error: 'Version file data missing' });
            }

            reply.header('Content-Type', version.attachment!.mimetype);
            reply.header('Content-Disposition', attachmentDisposition(item.name));

            const stream = await storageService.createReadStream(version.attachment!.url);
            stream.on('error', (err) => {
                logger.error(`Error streaming version ${versionId} of item ${itemId}:`, err);
            });
            return fileAnswer(stream as Readable);
        } catch (error) {
            throw internal(error, 'Error downloading item version:');
        }
    });
}

/** The one instance the typed routes mount (was created in routes/collections.ts). */
export const collectionController = new CollectionController();

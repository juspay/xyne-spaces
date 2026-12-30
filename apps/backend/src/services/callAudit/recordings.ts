import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { CallAuditRecording } from '@prisma/client';
import { db } from '@/database/client';
import { getStorageService } from '@/services/storage';
import { repairMojibakeFilename, toDisplayFilename } from '@/utils/filename';
import { logger } from '@/utils/logger';
import { MAX_RECORDING_BYTES, RECORDING_EXTENSIONS, RECORDING_TYPES, type RecordingExtension } from './types';

// Recordings uploaded on the Call Audit page (call_audit_recordings), audited like a desk's calls. They
// belong to no desk: only the person who uploaded one may list, audit, play and delete it.

/** Every file here is under this prefix, apart from the files of chats and workflows: their routes never open one. */
const KEY_PREFIX = 'call-audit/recordings';
/** One chunk in flight per upload. A multiple of 256 KiB, as GCS requires. */
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const PAGE_SIZE = 50;
/** An audit that failed did not check the recording. */
const COUNTED_AUDITS = ['pending', 'running', 'done'];

/** What may be uploaded: any recording an audit can take. */
export const UPLOAD_LIMITS = { extensions: RECORDING_EXTENSIONS, maxBytes: MAX_RECORDING_BYTES };

/** Whose uploads are meant. */
export interface Uploader {
  workspaceId: string;
  userId: string;
}
const uploadsOf = ({ workspaceId, userId }: Uploader) => ({ workspaceId, uploadedBy: userId });

/** A recording as the page lists it. */
export interface UploadedRecording {
  id: string;
  fileName: string;
  /** What the file is, by its name. */
  contentType: string;
  sizeBytes: number;
  createdAt: Date;
}

/** `deleted`: its file was removed, so it can't be played or audited any more. */
export type AuditedRecording = UploadedRecording & { deleted: boolean };

/** The kind of recording a file is by its name, or null when it is none that an audit takes. */
export function recordingKind(fileName: string): RecordingExtension | null {
  const extension = extname(fileName).slice(1).toLowerCase();
  return RECORDING_EXTENSIONS.find((one) => one === extension) ?? null;
}

/** The name to keep for a file as the browser sent it. */
export const uploadedName = (sentName: string): string => toDisplayFilename(repairMojibakeFilename(sentName), 'recording');

/** What the recording's file is. Read from where it is kept, which ends in its kind whatever the file is called. */
export function recordingType({ storageKey }: Pick<CallAuditRecording, 'storageKey'>): string {
  const kind = recordingKind(storageKey);
  return kind ? RECORDING_TYPES[kind] : 'application/octet-stream';
}

const toRecording = (row: CallAuditRecording): UploadedRecording => {
  const { id, fileName, sizeBytes, createdAt } = row;
  return { id, fileName, contentType: recordingType(row), sizeBytes, createdAt };
};

// ─── As a call of an audit ──────────────────────────────────────────────────────────────────────

/**
 * How an uploaded recording is named among the calls of an audit (CallAuditRequest.callIds, and the
 * "Audit calls" step's `callIds`): `recording:<id>`. A desk call goes by its own id.
 */
const REF_PREFIX = 'recording:';
export const recordingRef = (id: string): string => `${REF_PREFIX}${id}`;
export const recordingIdOf = (ref: string): string | null => (ref.startsWith(REF_PREFIX) ? ref.slice(REF_PREFIX.length) : null);

// ─── The file ───────────────────────────────────────────────────────────────────────────────────

/** Streams an upload into the object store. Answers where it is, and how large. */
export async function storeRecording(workspaceId: string, kind: RecordingExtension, body: NodeJS.ReadableStream): Promise<{ path: string; size: number }> {
  const { path, size } = await getStorageService().uploadStreamToPath(body, {
    path: `${KEY_PREFIX}/${workspaceId}/${randomUUID()}.${kind}`,
    // By its kind, not as the browser named it: this is what a player is told later.
    contentType: RECORDING_TYPES[kind],
    resumable: true,
    chunkSize: UPLOAD_CHUNK_BYTES,
  });
  return { path, size };
}

/** Removes a stored file that no recording points at: an upload that was refused, or whose row could not be saved. */
export async function discardStoredRecording(key: string): Promise<void> {
  await getStorageService()
    .deleteFile(key)
    .catch((error: unknown) => logger.warn(`[CALL-AUDIT] Could not remove the unused upload ${key}`, { error }));
}

/** The recording's file, to play. Null when it is gone. */
export async function openRecording({ storageKey, deletedAt }: CallAuditRecording): Promise<{ stream: NodeJS.ReadableStream; size: number | undefined } | null> {
  if (deletedAt) return null;
  const object = await getStorageService().getObject(storageKey);
  return object && { stream: object.stream, size: object.info.size };
}

/** The recording's bytes, for an audit. Null when its file is gone. */
export async function readRecording({ storageKey, deletedAt }: CallAuditRecording): Promise<Buffer | null> {
  const storage = getStorageService();
  if (deletedAt || !(await storage.headObject(storageKey))) return null;
  return storage.getFileBuffer(storageKey);
}

// ─── A person's uploads ─────────────────────────────────────────────────────────────────────────

/** Keeps a stored upload as a recording of the person. */
export async function addRecording(uploader: Uploader, file: { fileName: string; storageKey: string; sizeBytes: number }): Promise<UploadedRecording> {
  return toRecording(await db.callAuditRecording.create({ data: { ...uploadsOf(uploader), ...file } }));
}

/**
 * The person's uploads that still have their file, newest first, a page at a time. `cursor` is the
 * `nextCursor` of the page before. `auditCount`: the audits that took it, without those that failed.
 */
export async function findRecordings(uploader: Uploader, cursor?: string): Promise<{ recordings: (UploadedRecording & { auditCount: number })[]; nextCursor: string | null }> {
  const rows = await db.callAuditRecording.findMany({
    where: { ...uploadsOf(uploader), deletedAt: null },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: PAGE_SIZE + 1,
    ...(cursor && { cursor: { id: cursor }, skip: 1 }),
  });
  const page = rows.slice(0, PAGE_SIZE);
  if (page.length === 0) return { recordings: [], nextCursor: null };
  const audits = await db.callAudit.groupBy({
    by: ['recordingId'],
    where: { workspaceId: uploader.workspaceId, recordingId: { in: page.map(({ id }) => id) }, status: { in: COUNTED_AUDITS } },
    _count: { _all: true },
  });
  const counts = new Map(audits.map((group) => [group.recordingId, group._count._all]));
  return {
    recordings: page.map((row) => ({ ...toRecording(row), auditCount: counts.get(row.id) ?? 0 })),
    nextCursor: rows.length > PAGE_SIZE ? (page.at(-1)?.id ?? null) : null,
  };
}

/**
 * Removes the recording's file and takes it off its uploader's list. The row stays, so the results of its
 * audits still name it. The file goes first: a recording is never listed as gone while its file is kept.
 */
export async function deleteRecording({ id, storageKey }: CallAuditRecording): Promise<void> {
  await getStorageService().deleteFile(storageKey);
  await db.callAuditRecording.update({ where: { id }, data: { deletedAt: new Date() } });
}

/** The picked uploads of the person that can still be audited, by id. */
export async function findPickedRecordings(uploader: Uploader, ids: string[]): Promise<string[]> {
  const rows = await db.callAuditRecording.findMany({
    where: { id: { in: ids }, ...uploadsOf(uploader), deletedAt: null },
    select: { id: true },
  });
  return rows.map(({ id }) => id);
}

/** Who uploaded these recordings, and their names, by id. One that does not exist is left out. */
export async function findRecordingDetails(ids: string[], workspaceId: string): Promise<Map<string, { uploadedBy: string; fileName: string }>> {
  if (ids.length === 0) return new Map();
  const rows = await db.callAuditRecording.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true, uploadedBy: true, fileName: true } });
  return new Map(rows.map(({ id, uploadedBy, fileName }) => [id, { uploadedBy, fileName }]));
}

/** The person's uploads that were audited, by id, also when their file is gone. */
export async function findAuditedRecordings(uploader: Uploader, ids: string[]): Promise<Map<string, AuditedRecording>> {
  const rows = await db.callAuditRecording.findMany({ where: { id: { in: ids }, ...uploadsOf(uploader) } });
  return new Map(rows.map((row) => [row.id, { ...toRecording(row), deleted: row.deletedAt !== null }]));
}

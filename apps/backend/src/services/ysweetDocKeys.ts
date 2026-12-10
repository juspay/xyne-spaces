import { listCanvasDocIds, resolveYSweetDocWorkspaceId } from '@/bypassAcl/ysweetServices';
import { config } from '@/config/env';
import { getEncryptionProvider, type YSweetDocKey } from '@/services/encryption';
import { redisService } from '@/services/redisService';
import { getStorageService } from '@/services/storage/storageServiceFactory';
import { logger } from '@/utils/logger';

/**
 * Keys of the canvas docs y-sweet encrypts itself (its Y_SWEET_STORE_ENCRYPTION), while
 * Y_SWEET_DOC_KEYS_ENABLED is on (unset: ENABLE_STORAGE_ENCRYPTION). The backend sends a doc's key, sealed to y-sweet, on every call
 * that can load the doc (ticket, as-update, update); y-sweet never asks for one. Redis keeps the
 * sealed key so an open does not call the encryption service each time. An entry is useless
 * without y-sweet's private key.
 */

/** Under the one-hour life of the grant in an entry. */
const DOC_KEY_TTL_SECONDS = 50 * 60;
/** An open with less than this left fetches the key again. */
const DOC_KEY_REFRESH_BELOW_SECONDS = 25 * 60;

function docKeyRedisKey(docId: string): string {
  return `ysweet:doc-key:${docId}`;
}

/** The doc's object in y-sweet's store, as y-sweet names it. */
function docObjectKey(docId: string): string {
  const prefix = config.ysweet.storagePrefix.replace(/\/+$/, '');
  return `${prefix ? `${prefix}/` : ''}${docId}/data.ysweet`;
}

function parseDocKey(raw: string | null): YSweetDocKey | null {
  if (!raw) return null;
  const { wrappedKey, grant } = JSON.parse(raw) as Partial<YSweetDocKey>;
  return typeof wrappedKey === 'string' && typeof grant === 'string' ? { wrappedKey, grant } : null;
}

/**
 * Asks the encryption service by doc id. Only a doc it has no record of (404) needs the object's
 * metadata: a CSEK doc by the digest GCS keeps of its key, else the stored `enc-wdek`; no key at
 * all (no object, or a plain one) makes a new key.
 */
async function sealByDocId(workspaceId: string, docId: string): Promise<YSweetDocKey> {
  const recorded = await sealRecorded(workspaceId, docId);
  if (recorded) return recorded;
  // TODO: remove this fallback, and backfillYSweetDocKeys, once the backfill leaves no doc unrecorded.
  return sealFromObject(workspaceId, docId, await headDocObject(docId));
}

/** The recorded key, or null when Enc has no record of the doc (404). */
async function sealRecorded(workspaceId: string, docId: string): Promise<YSweetDocKey | null> {
  try {
    // explicit false: an unrecorded doc must 404 here, never get a new key.
    return await getEncryptionProvider().sealYSweetDocKey({ workspaceId, docId, keyType: 'STORAGE', create: false });
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
    return null;
  }
}

function headDocObject(docId: string) {
  if (!config.gcs.canvasBucketName) {
    throw new Error('GCS_CANVAS_BUCKET_NAME is not set; keys of unrecorded y-sweet docs are looked up from the doc object');
  }
  return getStorageService(config.gcs.canvasBucketName).headObject(docObjectKey(docId));
}

/** Records the key the object names (or a new one when it names none) and seals it. */
function sealFromObject(workspaceId: string, docId: string, object: { keySha256?: string; metadata?: Record<string, string> } | null) {
  const keySha256 = object?.keySha256;
  const storedWrappedKey = object?.metadata?.['enc-wdek'];
  return getEncryptionProvider().sealYSweetDocKey({
    workspaceId,
    docId,
    keyType: keySha256 ? 'CSEK' : 'STORAGE',
    ...(keySha256 ? { keySha256 } : {}),
    ...(storedWrappedKey ? { wrappedKey: storedWrappedKey } : { create: !keySha256 }),
  });
}

/** The doc's key sealed to y-sweet, for a call that can load the doc; null with doc keys off. */
export async function prepareYSweetDocKey(docId: string): Promise<YSweetDocKey | null> {
  if (!config.ysweet.docKeys) {
    return null;
  }
  const redisKey = docKeyRedisKey(docId);
  const [[, ttl], [, raw]] = (await redisService.getClient().multi().ttl(redisKey).get(redisKey).exec()) as [[unknown, number], [unknown, string | null]];
  if (ttl > DOC_KEY_REFRESH_BELOW_SECONDS) {
    const cached = parseDocKey(raw);
    if (cached) return cached;
  }
  const workspaceId = await resolveYSweetDocWorkspaceId(docId);
  if (!workspaceId) {
    throw new Error(`No canvas owns y-sweet doc ${docId}`);
  }
  const docKey = await sealByDocId(workspaceId, docId);
  await redisService.set(redisKey, JSON.stringify(docKey), DOC_KEY_TTL_SECONDS);
  return docKey;
}

/**
 * A doc made just now has no record and no object, so one `create` call makes its key and the
 * by-id 404 and GCS read are skipped. Enc returns a recorded key first, so a reused id is safe.
 * On failure the next call takes the normal lookup.
 */
export async function createYSweetDocKey(docId: string, knownWorkspaceId?: string): Promise<void> {
  if (!config.ysweet.docKeys) return;
  try {
    const workspaceId = knownWorkspaceId ?? (await resolveYSweetDocWorkspaceId(docId));
    if (!workspaceId) return;
    const docKey = await getEncryptionProvider().sealYSweetDocKey({ workspaceId, docId, keyType: 'STORAGE', create: true });
    await redisService.set(docKeyRedisKey(docId), JSON.stringify(docKey), DOC_KEY_TTL_SECONDS);
  } catch (error) {
    logger.warn(`[YSweetDocKeys] create key failed for new doc ${docId}; the next call looks it up`, { error });
  }
}

/**
 * One page of the store key backfill: each canvas doc (its id, and the legacy view/edit ids) that
 * has an object but no Enc record gets one, from the object's key, or a new key for a plain object.
 * It only adds: Enc keeps a key it already has. A dry run records nothing.
 */
export async function backfillYSweetDocKeys(opts: { dryRun: boolean; cursor: string | null; limit: number }) {
  if (!config.ysweet.docKeys) throw new Error('Y-Sweet doc keys are off (Y_SWEET_DOC_KEYS_ENABLED / ENABLE_STORAGE_ENCRYPTION): docs have no store keys');
  const canvases = await listCanvasDocIds(opts.cursor, opts.limit);
  const result = { docs: 0, alreadyRecorded: 0, fromObject: 0, newForPlain: 0, noObject: 0, failed: [] as { docId: string; error: string }[] };
  const one = async (workspaceId: string, docId: string) => {
    result.docs++;
    try {
      if (await sealRecorded(workspaceId, docId)) return void result.alreadyRecorded++;
      const object = await headDocObject(docId);
      if (!object) return void result.noObject++;
      if (!opts.dryRun) await sealFromObject(workspaceId, docId, object);
      if (object.keySha256 || object.metadata?.['enc-wdek']) result.fromObject++;
      else result.newForPlain++;
    } catch (error) {
      // Enc's reason (e.g. "wrappedKey does not match keySha256") is in the body, not the message.
      const body = (error as { body?: unknown }).body;
      const message = error instanceof Error ? error.message : String(error);
      result.failed.push({ docId, error: body === undefined ? message : `${message}: ${JSON.stringify(body)}` });
    }
  };
  const jobs = canvases.flatMap(c => [...new Set([c.id, c.viewAccessId, c.editAccessId])].filter((id): id is string => !!id).map(id => () => one(c.workspaceId, id)));
  for (let i = 0; i < jobs.length; i += 10) await Promise.all(jobs.slice(i, i + 10).map(job => job()));
  return { ...result, nextCursor: canvases.at(-1)?.id ?? null, done: canvases.length < opts.limit };
}

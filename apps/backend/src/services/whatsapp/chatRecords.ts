import { createHash } from 'crypto';
import { once } from 'events';
import readline from 'readline';
import { PassThrough } from 'stream';
import { FILE_CHUNK_OVERHEAD } from '@xyne/shared';
import { runIngestParser, whatsappNameKey, type WhatsAppChatContext, type WhatsAppChatSummaryFacts, type WhatsAppMessageFacts } from '@xyne/transform';
import { listCustomEmojiNamesForMigration } from '@/bypassAcl/migrationServices';
import { config } from '@/config/env';
import { decryptBuffer, decryptStream, encryptBuffer, encryptStream, isMigrationEncryptionConfigured } from '@/migration/self-serve/migrationCrypto';
import { getEncryptionProvider, type IngestRecord } from '@/services/encryption';
import { redisService } from '@/services/redisService';
import { getStorageService } from '@/services/storage';
import { SafeStorageService } from '@/services/storage/safeStorageService';
import { logger } from '@/utils/logger';
import type { StagedWhatsAppExport } from './stagedExports';

/**
 * Reading a staged WhatsApp chat into the records an import writes (`whatsappChat`), without the
 * backend holding its text. A chat stored encrypted is read by the encryption service one piece
 * at a time: the backend sends a run of the stored file's chunks (still encrypted) and the carry
 * the previous piece returned, and gets back facts and encrypted values. A chat stored plain
 * (storage encryption off) is read here the same way. The records go to an encrypted dump in the
 * migration bucket, with a summary of their facts for previews; both are kept per mapping (its
 * names decide the mentions), so a changed mapping reads the chat again.
 */

/** Plaintext bytes per piece: with its carry, a request stays well under the encryption service's 10 MB. */
const PIECE_BYTES = 2 * 1024 * 1024;
const STATUS_TTL_SECONDS = 60 * 60 * 24 * 7;
/** A reading holds this lock, renewed every piece: one that stops renewing it is taken over. */
const LOCK_TTL_SECONDS = 10 * 60;
const WAIT_POLL_MS = 2_000;

export type ChatMessageRecord = { facts: WhatsAppMessageFacts; values: Record<string, string> };

/** A chat's importable messages, as a preview counts them, from their facts. */
export type WhatsAppChatSummary = {
  dayFirst: boolean;
  messageCount: number;
  systemCount: number;
  editedCount: number;
  omittedCount: number;
  mediaReferenceCount: number;
  /** Senders by name, in order of their first message. */
  senders: string[];
  /** Senders that are phone numbers: each key once, with its first (encrypted) value. */
  phoneSenders: Array<{ key: string; value: string }>;
  /** Mapped names mentioned anywhere: people the import must resolve besides its senders. */
  mentionedParticipants: string[];
  /** Files messages refer to: each key once, with its first (encrypted) reference. */
  mediaRefs: Array<{ key: string; value: string }>;
  /** Earliest and latest message, for both date orders until `dayFirst` picks one. */
  range: Record<'dayFirst' | 'monthFirst', { min: number; max: number } | null>;
};

export type ChatReadStatus = { status: 'reading' | 'ready' | 'failed'; piecesRead: number; piecesTotal: number; error: string | null };

/** When a message was sent, its date read as `dayFirst` says (the server's time zone, as imports always were). */
export function whatsappMessageTime(facts: Pick<WhatsAppMessageFacts, 'date' | 'time'>, dayFirst: boolean): Date {
  const [p1, p2, year] = facts.date;
  const [hours, minutes, seconds] = facts.time;
  return new Date(year, (dayFirst ? p2 : p1) - 1, dayFirst ? p1 : p2, hours, minutes, seconds, 0);
}

/** Which reading of a chat `mentionNames` needs: the same names, in any order or case, read it once. */
export function mentionFingerprint(mentionNames: readonly string[]): string {
  const keys = [...new Set(mentionNames.map(whatsappNameKey).filter(Boolean))].sort();
  return createHash('sha256').update(keys.join('\n')).digest('hex').slice(0, 32);
}

class SummaryBuilder {
  private messageCount = 0;
  private systemCount = 0;
  private editedCount = 0;
  private omittedCount = 0;
  private mediaReferenceCount = 0;
  private readonly senders = new Set<string>();
  private readonly phoneSenders = new Map<string, string>();
  private readonly mentioned = new Set<string>();
  private readonly mediaRefs = new Map<string, string>();
  private readonly range: WhatsAppChatSummary['range'] = { dayFirst: null, monthFirst: null };

  /** Adds a message record; false for a system message, which is counted and not imported. */
  add({ facts, values }: ChatMessageRecord): boolean {
    if (facts.system) {
      this.systemCount += 1;
      return false;
    }
    this.messageCount += 1;
    if (facts.edited) this.editedCount += 1;
    if (facts.omitted) this.omittedCount += 1;
    if (facts.sender) this.senders.add(facts.sender);
    if (facts.phoneSender && facts.senderKey && !this.phoneSenders.has(facts.senderKey)) this.phoneSenders.set(facts.senderKey, values.sender ?? '');
    facts.participants.forEach(name => this.mentioned.add(name));
    if (facts.mediaKey) {
      this.mediaReferenceCount += 1;
      if (!this.mediaRefs.has(facts.mediaKey)) this.mediaRefs.set(facts.mediaKey, values.mediaRef ?? '');
    }
    for (const [order, dayFirst] of [['dayFirst', true], ['monthFirst', false]] as const) {
      const at = whatsappMessageTime(facts, dayFirst).getTime();
      if (Number.isNaN(at)) continue;
      const current = this.range[order];
      this.range[order] = current ? { min: Math.min(current.min, at), max: Math.max(current.max, at) } : { min: at, max: at };
    }
    return true;
  }

  build(dayFirst: boolean): WhatsAppChatSummary {
    return {
      dayFirst,
      messageCount: this.messageCount,
      systemCount: this.systemCount,
      editedCount: this.editedCount,
      omittedCount: this.omittedCount,
      mediaReferenceCount: this.mediaReferenceCount,
      senders: [...this.senders],
      phoneSenders: [...this.phoneSenders].map(([key, value]) => ({ key, value })),
      mentionedParticipants: [...this.mentioned],
      mediaRefs: [...this.mediaRefs].map(([key, value]) => ({ key, value })),
      range: this.range,
    };
  }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

class WhatsAppChatRecords {
  /** The dumps live in the migration bucket, encrypted by the backend (migrationCrypto), as the Slack import's do. */
  private get storage() {
    const bucket = config.gcs.migrationBucketName;
    if (!bucket) throw new Error('MIGRATION_GCS_BUCKET is not configured: WhatsApp imports keep their records there');
    if (!isMigrationEncryptionConfigured()) throw new Error('Migration encryption is not configured: WhatsApp imports keep their records encrypted');
    return getStorageService(bucket);
  }

  private paths(stage: StagedWhatsAppExport, fingerprint: string) {
    const base = `${stage.folder}/records-${fingerprint}`;
    return { dump: `${base}.jsonl`, summary: `${base}.summary.json` };
  }

  private statusKey(stage: StagedWhatsAppExport, fingerprint: string): string {
    return `whatsapp:staged:${stage.stagedFileId}:read:${fingerprint}`;
  }

  async status(stage: StagedWhatsAppExport, fingerprint: string): Promise<ChatReadStatus | null> {
    const raw = await redisService.getClient().get(this.statusKey(stage, fingerprint));
    return raw ? (JSON.parse(raw) as ChatReadStatus) : null;
  }

  /**
   * How far the chat's reading for `mentionNames` got, starting it in the background when no one
   * is reading it (never read, or its reader stopped). A failed reading is answered once, then
   * forgotten, so the next preview reads again.
   */
  async ensure(stage: StagedWhatsAppExport, mentionNames: readonly string[]): Promise<ChatReadStatus> {
    const fingerprint = mentionFingerprint(mentionNames);
    const current = await this.status(stage, fingerprint);
    if (current?.status === 'ready' || (current?.status === 'reading' && (await this.locked(stage, fingerprint)))) return current;
    if (current?.status === 'failed') {
      await redisService.getClient().del(this.statusKey(stage, fingerprint));
      return current;
    }
    void this.read(stage, fingerprint, mentionNames).catch(error =>
      logger.error('[WhatsAppMigration] Chat reading failed', { stagedFileId: stage.stagedFileId, error: errorText(error) }),
    );
    return { status: 'reading', piecesRead: 0, piecesTotal: current?.piecesTotal ?? 0, error: null };
  }

  /** The chat's summary for `mentionNames`, reading it first (or waiting for whoever is) when it is not read yet. */
  async summary(stage: StagedWhatsAppExport, mentionNames: readonly string[], onWait?: (status: ChatReadStatus) => Promise<void>): Promise<WhatsAppChatSummary> {
    const fingerprint = mentionFingerprint(mentionNames);
    for (;;) {
      const current = await this.status(stage, fingerprint);
      if (current?.status === 'ready') return this.readSummary(stage, fingerprint);
      if (current?.status === 'reading' && (await this.locked(stage, fingerprint))) {
        await onWait?.(current);
        await sleep(WAIT_POLL_MS);
        continue;
      }
      if (!(await this.read(stage, fingerprint, mentionNames))) {
        await sleep(WAIT_POLL_MS);
        continue;
      }
      const after = await this.status(stage, fingerprint);
      if (after?.status !== 'ready') throw new Error(after?.error ?? 'The chat could not be read');
    }
  }

  /** A read chat's message records (system messages left out), in file order. */
  async *records(stage: StagedWhatsAppExport, mentionNames: readonly string[]): AsyncGenerator<ChatMessageRecord> {
    const { dump } = this.paths(stage, mentionFingerprint(mentionNames));
    const lines = readline.createInterface({ input: decryptStream(await this.storage.createReadStream(dump)), crlfDelay: Infinity });
    for await (const line of lines) {
      if (line) yield JSON.parse(line) as ChatMessageRecord;
    }
  }

  /** Deletes every reading of a staged chat (its records are no longer needed once imported). */
  async drop(stage: StagedWhatsAppExport): Promise<void> {
    const storage = this.storage;
    const files = await storage.listFiles(`${stage.folder}/records-`).catch(() => []);
    for (const file of files) {
      await storage.deleteFile(file.name).catch(error => logger.warn('[WhatsAppMigration] Failed to delete chat records', { stagedFileId: stage.stagedFileId, error: errorText(error) }));
    }
  }

  private async locked(stage: StagedWhatsAppExport, fingerprint: string): Promise<boolean> {
    return (await redisService.getClient().exists(`${this.statusKey(stage, fingerprint)}:lock`)) === 1;
  }

  private async setStatus(stage: StagedWhatsAppExport, fingerprint: string, status: ChatReadStatus): Promise<void> {
    await redisService.getClient().set(this.statusKey(stage, fingerprint), JSON.stringify(status), 'EX', STATUS_TTL_SECONDS);
  }

  private async readSummary(stage: StagedWhatsAppExport, fingerprint: string): Promise<WhatsAppChatSummary> {
    const buffer = await this.storage.getFileBuffer(this.paths(stage, fingerprint).summary);
    return JSON.parse(decryptBuffer(buffer).toString('utf8')) as WhatsAppChatSummary;
  }

  /** Reads the chat for `mentionNames` into its dump and summary; false when another reader holds it. */
  private async read(stage: StagedWhatsAppExport, fingerprint: string, mentionNames: readonly string[]): Promise<boolean> {
    const redis = redisService.getClient();
    const lockKey = `${this.statusKey(stage, fingerprint)}:lock`;
    if ((await redis.set(lockKey, '1', 'EX', LOCK_TTL_SECONDS, 'NX')) !== 'OK') return false;
    const { dump, summary } = this.paths(stage, fingerprint);
    const progress: ChatReadStatus = { status: 'reading', piecesRead: 0, piecesTotal: 0, error: null };
    const out = new PassThrough();
    const uploaded = this.storage.uploadStreamToPath(encryptStream(out), { path: dump, contentType: 'application/octet-stream', chunkSize: 8 * 1024 * 1024 });
    try {
      await this.setStatus(stage, fingerprint, progress);
      const customEmojiNames = await listCustomEmojiNamesForMigration(stage.workspaceId).catch(() => [] as string[]);
      const context: WhatsAppChatContext = { mentionNames: [...mentionNames], customEmojiNames };
      const builder = new SummaryBuilder();
      let dayFirst = true;
      const onTotal = (total: number) => {
        progress.piecesTotal = total;
      };
      for await (const items of chatPieces(stage, context, onTotal)) {
        for (const item of items) {
          if ((item.facts as { kind?: unknown }).kind === 'summary') {
            dayFirst = (item.facts as unknown as WhatsAppChatSummaryFacts).dayFirst;
            continue;
          }
          const record = item as unknown as ChatMessageRecord;
          if (builder.add(record) && !out.write(`${JSON.stringify(record)}\n`)) await once(out, 'drain');
        }
        progress.piecesRead += 1;
        await this.setStatus(stage, fingerprint, progress);
        await redis.expire(lockKey, LOCK_TTL_SECONDS);
      }
      out.end();
      await uploaded;
      await this.storage.uploadFileV2(encryptBuffer(Buffer.from(JSON.stringify(builder.build(dayFirst)))), { path: summary, contentType: 'application/octet-stream' });
      await this.setStatus(stage, fingerprint, { ...progress, status: 'ready' });
      return true;
    } catch (error) {
      out.destroy(error as Error);
      await uploaded.catch(() => undefined);
      // The reason, never the text: an encryption-service refusal names a request, not its content.
      await this.setStatus(stage, fingerprint, { ...progress, status: 'failed', error: `The chat could not be read: ${errorText(error)}` });
      throw error;
    } finally {
      await redis.del(lockKey);
    }
  }
}

/**
 * A file stored encrypted is read by the encryption service, whose values come back as workspace
 * ciphertext; the import composes and stores them through it, which needs API client encryption.
 */
export function requireEncryptionServiceReads(): void {
  if (!config.enc.apiClientEncryptionEnabled) {
    throw new Error('A WhatsApp export stored encrypted is imported through the encryption service: API_CLIENT_ENCRYPTION_ENABLED must be on');
  }
}

/**
 * The stored chat's records, one batch per piece: through the encryption service when it is
 * stored encrypted (a container), parsed here when it is plaintext. `onTotal` learns the number
 * of pieces before the first.
 */
async function* chatPieces(stage: StagedWhatsAppExport, context: WhatsAppChatContext, onTotal: (total: number) => void): AsyncGenerator<IngestRecord[]> {
  const storage = getStorageService();
  const layout = storage instanceof SafeStorageService ? await storage.encryptedLayout(stage.chat.path) : null;
  if (storage instanceof SafeStorageService && layout) {
    requireEncryptionServiceReads();
    const perPiece = Math.max(1, Math.floor(PIECE_BYTES / (layout.header.chunkSize + FILE_CHUNK_OVERHEAD)));
    onTotal(Math.ceil(layout.totalChunks / perPiece));
    let carry: string | undefined;
    for await (const run of storage.storedContainerRuns(stage.chat.path, PIECE_BYTES)) {
      const [result] = await getEncryptionProvider().ingest({
        workspaceId: stage.workspaceId,
        requests: [
          {
            parser: 'whatsappChat',
            file: { header: Buffer.from(run.header).toString('base64'), chunks: run.chunks },
            piece: carry ? { carry } : {},
            context,
          },
        ],
      });
      carry = result!.carry;
      yield result!.items;
    }
    return;
  }

  onTotal(Math.max(1, Math.ceil(stage.chat.size / PIECE_BYTES)));
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let state: string | null = null;
  let text = '';
  const parse = (final: boolean): IngestRecord[] => {
    const result = runIngestParser('whatsappChat', { text, state, final }, context);
    state = result.state ?? null;
    text = '';
    return result.items.map(({ facts, values }) => ({ facts, values }));
  };
  for await (const chunk of (await storage.createReadStream(stage.chat.path)) as AsyncIterable<Buffer>) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length >= PIECE_BYTES) yield parse(false);
  }
  text += decoder.decode();
  yield parse(true);
}

export const whatsappChatRecords = new WhatsAppChatRecords();

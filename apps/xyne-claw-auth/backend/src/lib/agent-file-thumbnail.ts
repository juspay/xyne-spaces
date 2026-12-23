import { Worker } from "node:worker_threads";
import { prisma } from "../db.js";
import { currentPrincipal, runAs } from "../acl/principal.js";
import { createLogger } from "../logger.js";
import { gcsService } from "../services/storageService.js";
import { errMsg } from "./errors.js";
import { canRenderThumbnail } from "./thumbnail-render.js";

const log = createLogger("agent-file-thumbnail");

export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
export const MAX_QUEUED_BYTES = 100 * 1024 * 1024;
const MAX_RUNNING = 2;
const RENDER_TIMEOUT_MS = 15_000;
const WORKER_HEAP_MB = 256;
const WORKER_URL = new URL("./thumbnail-render.worker.ts", import.meta.url);

export interface ThumbnailSource {
  id: string;
  url: string;
  mimeType: string;
  size: number;
}

type Render = (bytes: Uint8Array, mimeType: string) => Promise<Uint8Array | null>;
type Save = (source: ThumbnailSource, jpeg: Uint8Array) => Promise<void>;

export function renderInWorker(bytes: Uint8Array, mimeType: string): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    const copy = new Uint8Array(bytes);
    const worker = new Worker(WORKER_URL, {
      workerData: { bytes: copy, mimeType },
      transferList: [copy.buffer],
      resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
    });
    let settled = false;
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      settle();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("thumbnail render timed out"))), RENDER_TIMEOUT_MS);
    worker.once("message", (reply: { jpeg?: Uint8Array | null; error?: string }) =>
      finish(() => (reply.error === undefined ? resolve(reply.jpeg ?? null) : reject(new Error(reply.error)))),
    );
    worker.once("error", (err) => finish(() => reject(err)));
    worker.once("exit", (code) => finish(() => reject(new Error(`thumbnail worker exited with code ${code}`))));
  });
}

async function saveThumbnail(source: ThumbnailSource, jpeg: Uint8Array): Promise<void> {
  const thumbnailPath = `${source.url}_thumb.jpg`;
  await gcsService.uploadFile(Buffer.from(jpeg), thumbnailPath, "image/jpeg");
  await prisma.chatAttachment.update({ where: { id: source.id }, data: { thumbnailUrl: thumbnailPath } });
}

export function createThumbnailQueue(render: Render, save: Save) {
  let running = 0;
  let queuedBytes = 0;
  const waiting: Array<() => Promise<void>> = [];

  const pump = (): void => {
    while (running < MAX_RUNNING && waiting.length > 0) {
      const job = waiting.shift()!;
      running += 1;
      void job().finally(() => {
        running -= 1;
        pump();
      });
    }
  };

  return (source: ThumbnailSource, bytes: Uint8Array): Promise<void> => {
    if (!canRenderThumbnail(source.mimeType) || bytes.byteLength === 0 || bytes.byteLength > MAX_SOURCE_BYTES) {
      return Promise.resolve();
    }
    if (queuedBytes + bytes.byteLength > MAX_QUEUED_BYTES) {
      log.warn(`[thumbnail] queue full, skipped ${source.id}`);
      return Promise.resolve();
    }
    queuedBytes += bytes.byteLength;
    const principal = currentPrincipal();
    const work = async (): Promise<void> => {
      const jpeg = await render(bytes, source.mimeType);
      if (jpeg && jpeg.byteLength > 0) await save(source, jpeg);
    };
    return new Promise((resolve) => {
      waiting.push(async () => {
        try {
          await (principal ? runAs(principal, work) : work());
        } catch (err) {
          log.warn(`[thumbnail] ${source.id} (${source.mimeType}) failed: ${errMsg(err)}`);
        } finally {
          queuedBytes -= bytes.byteLength;
          resolve();
        }
      });
      pump();
    });
  };
}

const enqueue = createThumbnailQueue(renderInWorker, saveThumbnail);

export function queueAgentFileThumbnail(source: ThumbnailSource, bytes: Uint8Array): void {
  void enqueue(source, bytes);
}

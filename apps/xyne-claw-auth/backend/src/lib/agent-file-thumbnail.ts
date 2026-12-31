import { canRenderThumbnail, readThumbnail } from "xyne-claw-shared/reader";
import { prisma } from "../db.js";
import { currentPrincipal, runAs } from "../acl/principal.js";
import { createLogger } from "../logger.js";
import { gcsService } from "../services/storageService.js";
import { errMsg } from "./errors.js";

const log = createLogger("agent-file-thumbnail");

export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
export const MAX_QUEUED_BYTES = 100 * 1024 * 1024;
const MAX_RUNNING = 1;

export interface ThumbnailSource {
  id: string;
  url: string;
  mimeType: string;
}

type Render = (mimeType: string, bytes: Buffer) => Promise<Buffer | null>;
type Save = (source: ThumbnailSource, jpeg: Buffer) => Promise<void>;

async function saveThumbnail(source: ThumbnailSource, jpeg: Buffer): Promise<void> {
  const thumbnailPath = `${source.url}_thumb.jpg`;
  await gcsService.uploadFile(jpeg, thumbnailPath, "image/jpeg");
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

  return (source: ThumbnailSource, bytes: Buffer): Promise<void> => {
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
      const jpeg = await render(source.mimeType, bytes);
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

const enqueue = createThumbnailQueue(readThumbnail, saveThumbnail);

export function queueAgentFileThumbnail(source: ThumbnailSource, bytes: Buffer): void {
  void enqueue(source, bytes);
}

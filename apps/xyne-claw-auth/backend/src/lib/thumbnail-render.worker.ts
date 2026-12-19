import { parentPort, workerData } from "node:worker_threads";
import { renderThumbnail } from "./thumbnail-render.js";

const { bytes, mimeType } = workerData as { bytes: Uint8Array; mimeType: string };
try {
  const jpeg = await renderThumbnail(bytes, mimeType);
  parentPort?.postMessage({ jpeg: jpeg ? new Uint8Array(jpeg) : null });
} catch (err) {
  parentPort?.postMessage({ error: err instanceof Error ? err.message : String(err) });
}

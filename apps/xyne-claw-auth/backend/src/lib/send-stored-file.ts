import type { Response } from "express";
import { errorForLog } from "xyne-claw-shared/log-fields";
import { gcsService } from "../services/storageService.js";
import { createLogger } from "../logger.js";

const log = createLogger("send-stored-file");

/** Sends a stored file. The caller has set the status and headers; nothing is sent once the client leaves. */
export function sendStoredFile(res: Response, path: string, range?: { start: number; end: number }): void {
  if (res.destroyed) return;
  // Scripts in a stored document stay off when it is opened from our own origin.
  if (!res.hasHeader("Content-Security-Policy") && /html|svg|xml/i.test(String(res.getHeader("Content-Type") ?? ""))) {
    res.setHeader("Content-Security-Policy", "sandbox allow-same-origin");
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  const stream = gcsService.createReadStream(path, range);
  res.on("close", () => stream.destroy());
  stream.on("error", (err) => {
    log.error(`could not read a stored file: ${errorForLog(err)}`);
    if (res.headersSent) { res.destroy(); return; }
    for (const name of ["Content-Type", "Content-Length", "Content-Range", "Cache-Control", "Content-Disposition"]) res.removeHeader(name);
    res.status(500).json({ success: false, error: "Could not read the file" });
  });
  stream.pipe(res);
}

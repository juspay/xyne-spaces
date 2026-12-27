/**
 * Opening a stored file in a browser (lib/stored-files.ts): the data plane checks the person's
 * device signature for a file of their own; claw-auth relays the encrypted answer.
 */
import { Router, type Request, type Response } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { z } from "zod";
import { guard } from "../acl/guard.js";
import { DataPlaneError } from "../lib/data-plane.js";
import { errMsg } from "../lib/errors.js";
import { asyncHandler, badRequest, HttpError } from "../lib/http.js";
import { FILE_HEADER, FileId, openStoredFile } from "../lib/stored-files.js";
import { DeviceSignature, TransitKey } from "../lib/transit.js";
import { createLogger } from "../logger.js";
import { textActor } from "./texts.js";

const log = createLogger("files");
export const filesRouter: Router = Router();

const OpenBody = z.object({ id: FileId, key: TransitKey, deviceSignature: DeviceSignature }).strict();

// POST /files/open { id, key, deviceSignature } — the file encrypted to the browser's key.
filesRouter.post("/open", guard({ who: ["user"] }), asyncHandler(async (req: Request, res: Response) => {
  const body = OpenBody.safeParse(req.body ?? {});
  if (!body.success) throw badRequest("id (a file's), key ({ id, publicKey }) and deviceSignature are required");
  const { id, key, deviceSignature } = body.data;
  const gone = new AbortController();
  res.once("close", () => gone.abort());
  let file: globalThis.Response;
  try {
    file = await openStoredFile(textActor(req), { id, key, deviceSignature }, gone.signal);
  } catch (err) {
    log.warn(`[files/open] ${errMsg(err)}`);
    // Busy is the browser's to try again (browser/files.ts); any other failure of the plane isn't its to know.
    if (err instanceof DataPlaneError && (err.status < 500 || err.reason === "files-busy")) throw new HttpError(err.status, err.reason ?? "refused", err.reason);
    throw new HttpError(502, "The data plane did not answer", "data-plane");
  }
  res.status(200);
  for (const name of ["content-length", FILE_HEADER]) {
    const value = file.headers.get(name);
    if (value) res.setHeader(name, value);
  }
  res.setHeader("content-type", "application/octet-stream");
  res.setHeader("cache-control", "no-store");
  // An answer cut short ends the reply short too: the browser takes nothing less than the whole.
  await pipeline(Readable.fromWeb(file.body as ReadableStream), res).catch((err: unknown) => log.warn(`[files/open] ${id} ended early: ${errMsg(err)}`));
}));

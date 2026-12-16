/**
 * Risky admin actions need the admin's passkey (user verification) for exactly that action and
 * target, every time. A stolen admin session or token can't do them on its own, and neither
 * can a script in the admin's browser: the device key signs silently, a passkey doesn't.
 *
 * The browser asks for a challenge (POST /devices/challenge { purpose: "admin", action, target }),
 * the admin approves it with their passkey, and sends the result in the `x-claw-admin-passkey`
 * header: base64url JSON { challenge, assertion }. The data plane checks it (devices.rs
 * admin-confirm) and uses the challenge once; claw-auth only relays it.
 *
 * Admin routes that change the system (who is admin, credentials, connectors, LLM endpoint policy,
 * gateways, global agents, approvals that grant something) take the `adminPasskey` middleware:
 * action is the HTTP method, target is the path after `/api/v1` with its query and the SHA-256 of
 * the body (adminWriteTarget), so one approval is for exactly that request. The browser computes
 * the same (packages/xyne-claw-shared/browser/device.ts adminWriteTarget); it asks for the passkey
 * when a route answers 403 `admin-passkey-required`, and sends the request again.
 */
import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { DataPlaneError, deviceCall } from "./data-plane.js";
import { HttpError } from "./http.js";
import { verifiedUser } from "../middleware/require-auth.js";

export const ADMIN_PASSKEY_HEADER = "x-claw-admin-passkey";

const b64 = z.base64url();
const Proof = z.object({
  challenge: b64,
  assertion: z.object({ id: b64, clientDataJSON: b64, authenticatorData: b64, signature: b64 }),
});

/** Throws 403 unless the request carries the admin's passkey approval of `action` on `target`. */
export async function requireAdminPasskey(req: Request, action: string, target: string): Promise<void> {
  const user = verifiedUser(req);
  if (!user || user.via !== "session") throw new HttpError(403, "browser-session-required");
  const raw = req.headers[ADMIN_PASSKEY_HEADER];
  let proof: z.output<typeof Proof> | undefined;
  try {
    proof = typeof raw === "string" ? Proof.parse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))) : undefined;
  } catch {
    proof = undefined;
  }
  if (!proof) throw new HttpError(403, "admin-passkey-required");
  try {
    await deviceCall("admin-confirm", { orgId: user.orgId ?? "-", userId: user.userId }, { ...proof, action, target });
  } catch (err) {
    if (err instanceof DataPlaneError && err.status < 500) throw new HttpError(403, err.reason ?? "admin-passkey-invalid");
    throw err;
  }
}

/** `<path after /api/v1, with its query>#<sha256 hex of the body>`; the data plane takes up to 256 characters. */
export function adminWriteTarget(path: string, body: Buffer | string | undefined): string {
  return `${path}#${createHash("sha256").update(body ?? "").digest("hex")}`;
}

/** Route middleware: this request needs the admin's passkey for exactly its method, path and body. */
export async function adminPasskey(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const url = req.originalUrl;
    const path = url.slice(url.indexOf("/api/v1/") + "/api/v1".length);
    const body = (req as unknown as { rawBody?: Buffer }).rawBody;
    await requireAdminPasskey(req, req.method, adminWriteTarget(path, body));
    next();
  } catch (err) {
    next(err);
  }
}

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
 *   requireAdminPasskey -> claw-auth asks the data plane to confirm the passkey before it acts itself
 *   adminPasskeyActor   -> the proof read and handed on whole, for a data plane call that checks it itself
 *                          (every sandbox environment action): claw-auth can't skip that check
 */
import type { Request } from "express";
import { z } from "zod";
import { DataPlaneError, connectionActor, deviceCall, type AdminPasskeyProof, type SandboxActor } from "./data-plane.js";
import { HttpError } from "./http.js";
import { verifiedUser } from "../middleware/require-auth.js";

export const ADMIN_PASSKEY_HEADER = "x-claw-admin-passkey";

const b64 = z.base64url();
const Proof = z.object({
  challenge: b64,
  assertion: z.object({ id: b64, clientDataJSON: b64, authenticatorData: b64, signature: b64 }),
});

/**
 * The admin's passkey approval the request carries, read but not checked: for a data plane call that checks it
 * itself, in the same call that acts. Throws 403 when the caller is not a browser session or sent none.
 */
export function adminPasskeyProof(req: Request): { user: { orgId: string | undefined; userId: string }; proof: AdminPasskeyProof } {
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
  return { user: { orgId: user.orgId, userId: user.userId }, proof };
}

/**
 * The admin acting with a passkey proof, as the data plane names them, and the proof, for a data plane call that checks
 * it itself (the sandbox-env calls): claw-auth only relays it.
 */
export async function adminPasskeyActor(req: Request): Promise<{ actor: SandboxActor; passkey: AdminPasskeyProof }> {
  const { user, proof } = adminPasskeyProof(req);
  const org = user.orgId ?? (await connectionActor(user.userId)).orgId;
  return { actor: { org, user: user.userId }, passkey: proof };
}

/** Throws 403 unless the request carries the admin's passkey approval of `action` on `target`. */
export async function requireAdminPasskey(req: Request, action: string, target: string): Promise<void> {
  const { user, proof } = adminPasskeyProof(req);
  try {
    await deviceCall("admin-confirm", { orgId: user.orgId ?? "-", userId: user.userId }, { ...proof, action, target });
  } catch (err) {
    if (err instanceof DataPlaneError && err.status < 500) throw new HttpError(403, err.reason ?? "admin-passkey-invalid");
    throw err;
  }
}

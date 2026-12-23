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
 * Reading the org's list of git tokens (sandbox-org-tokens-list on the Claw org) takes a passkey of its own, each time,
 * in the `x-claw-org-tokens-passkey` header: an approval reads the list too, so it carries both.
 *
 *   requireAdminPasskey -> claw-auth asks the data plane to confirm the passkey before it acts itself
 *   adminPasskeyActor   -> the proof read and handed on whole, for a data plane call that checks it itself
 *                          (every sandbox environment action): claw-auth can't skip that check
 *   orgTokensPasskeyOf  -> the list's proof, read and handed on whole the same way; null when the request has none
 *   passedOnPasskeyProof -> the proof Spaces passed on from the admin's browser, unchanged, on the one Spaces route
 *                          that takes one (a sandbox profile's switch, sandbox-profiles-internal.ts): read and
 *                          handed on whole the same way, for the person Spaces names. The data plane checks it
 *                          is that person's, in their org, for exactly that switch, once
 */
import type { Request } from "express";
import { z } from "zod";
import { SANDBOX_ORG_TOKENS_PASSKEY_HEADER } from "xyne-claw-shared/sandbox-env/passkey-actions";
import { DataPlaneError, connectionActor, deviceCall, type AdminPasskeyProof, type SandboxActor } from "./data-plane.js";
import { HttpError } from "./http.js";
import { verifiedUser } from "../middleware/require-auth.js";

export const ADMIN_PASSKEY_HEADER = "x-claw-admin-passkey";

const b64 = z.base64url();
const Proof = z.object({
  challenge: b64,
  assertion: z.object({ id: b64, clientDataJSON: b64, authenticatorData: b64, signature: b64 }),
});

/** The proof in `header` (base64url JSON { challenge, assertion }); undefined when it is none. */
function proofHeader(req: Request, header: string): AdminPasskeyProof | undefined {
  const raw = req.headers[header];
  try {
    return typeof raw === "string" ? Proof.parse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))) : undefined;
  } catch {
    return undefined;
  }
}

/** The proof in `header`, from a browser session only (403 for anything else); undefined when it is none. */
function proofIn(req: Request, header: string): { user: { orgId: string | undefined; userId: string }; proof: AdminPasskeyProof | undefined } {
  const user = verifiedUser(req);
  if (!user || user.via !== "session") throw new HttpError(403, "browser-session-required");
  return { user: { orgId: user.orgId, userId: user.userId }, proof: proofHeader(req, header) };
}

/**
 * The admin's passkey approval Spaces passed on, unchanged, in the `x-claw-admin-passkey` header, read but not checked:
 * for a data plane call that checks it itself, for the person Spaces names (the caller is Spaces' service assertion,
 * never a browser). 403 when there is none.
 */
export function passedOnPasskeyProof(req: Request): AdminPasskeyProof {
  const proof = proofHeader(req, ADMIN_PASSKEY_HEADER);
  if (!proof) throw new HttpError(403, "This needs your passkey; nothing was changed", "admin-passkey-required");
  return proof;
}

/**
 * The admin's passkey approval the request carries, read but not checked: for a data plane call that checks it
 * itself, in the same call that acts. Throws 403 when the caller is not a browser session or sent none.
 */
export function adminPasskeyProof(req: Request): { user: { orgId: string | undefined; userId: string }; proof: AdminPasskeyProof } {
  const { user, proof } = proofIn(req, ADMIN_PASSKEY_HEADER);
  if (!proof) throw new HttpError(403, "admin-passkey-required");
  return { user, proof };
}

/**
 * The admin's passkey for reading the org's list of git tokens, read but not checked (the data plane checks it, in the
 * call that reads the list, for sandbox-org-tokens-list on the actor's Claw org): null when the request carries none,
 * and then nothing reads the list for it. Throws 403 for one sent by anything but a browser session, or that is no proof.
 */
export function orgTokensPasskeyOf(req: Request): AdminPasskeyProof | null {
  if (req.headers[SANDBOX_ORG_TOKENS_PASSKEY_HEADER] === undefined) return null;
  const { proof } = proofIn(req, SANDBOX_ORG_TOKENS_PASSKEY_HEADER);
  if (!proof) throw new HttpError(403, "admin-passkey-required");
  return proof;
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

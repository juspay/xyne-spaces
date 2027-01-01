/**
 * An admin's changes need the admin's passkey (user verification) for exactly that action and
 * target, every time.
 *
 * The browser asks for a challenge (POST /devices/challenge { purpose: "admin", action, target }; for
 * a connector's address, purpose "org-address", and for an agent admin's action, "agent-admin":
 * both name the org too), the admin approves it with their passkey, and sends the result in the `x-claw-admin-passkey`
 * header: base64url JSON { challenge, assertion }. The data plane checks it (devices.rs
 * admin-confirm) and uses the challenge once; claw-auth only relays it.
 */
import crypto from "node:crypto";
import type { Request } from "express";
import { prisma } from "../db.js";
import { DataPlaneError, deviceCall } from "./data-plane.js";
import { badRequest, HttpError } from "./http.js";
import { PasskeyProof } from "./passkey-proof.js";
import { verifiedUser } from "../middleware/require-auth.js";

/**
 * Whose action it is. An org admin's needs the caller on the data plane's admin list. An agent
 * admin's doesn't: claw-auth keeps who they are, so its route checks that first.
 */
export type AdminActionRole = "org-admin" | "agent-admin";

/** The most people or things one approval takes. */
export const MAX_LIST = 100;

/** People of a list changed at the same time. */
export const LIST_CONCURRENCY = 5;

/** One approval of a change to several: how many, and the SHA-256 of their sorted ids, one per line (browser/device.ts listTarget). */
export const listTarget = (ids: readonly string[]): string =>
  `${ids.length} ${crypto.createHash("sha256").update([...ids].sort().join("\n")).digest("hex")}`;

/** What an approval calls something with a handle: its id too, since a handle can move to another one. */
export const handleTarget = ({ id, slug }: { id: string; slug: string }): string => `${id} ${slug}`;

/** One approval of exactly this content of a request, by its SHA-256 (browser/admin-approval.ts contentTarget). */
export const contentTarget = (content: unknown): string => crypto.createHash("sha256").update(JSON.stringify(content) ?? "").digest("hex");

/** The list a request sends in `field`: ids, each once and at most MAX_LIST. */
export function listOf(body: unknown, field: string): string[] {
  const sent = (body as Record<string, unknown> | undefined)?.[field];
  const ids = Array.isArray(sent) ? sent.map((v) => (typeof v === "string" ? v.trim() : "")) : [];
  if (ids.length === 0 || ids.some((v) => !v || /[\r\n]/.test(v))) throw badRequest(`${field} must be a list of ids`);
  if (ids.length > MAX_LIST) throw badRequest(`At most ${MAX_LIST} people at a time. Choose fewer.`);
  if (new Set(ids).size !== ids.length) throw badRequest("Someone is on the list twice.");
  return ids;
}

export const ADMIN_PASSKEY_HEADER = "x-claw-admin-passkey";

/** The people `target` names by id, of the caller's own org, for the admin to read next to the id. */
async function namesIn(target: string, orgId: string | undefined): Promise<Record<string, string>> {
  if (!orgId) return {};
  const people = await prisma.user.findMany({ where: { orgId, id: { in: target.split(" ") } }, select: { id: true, name: true, email: true } });
  return Object.fromEntries(people.map(({ id, name, email }) => [id, name ? `${name} (${email})` : email]));
}

/**
 * Throws 403 unless the request carries the admin's passkey approval of `action` on `target`.
 * Call it after the route's own checks and before the change: the browser first sends the request
 * without an approval, and this answer says what to approve. The browser makes `target` itself from
 * its request and shows the admin the same in words (browser/admin-approval.ts CHANGES): a new action
 * is added there too. One line, naming exactly what changes (e.g. the person and their new role).
 */
export async function requireAdminPasskey(req: Request, action: string, target: string, role: AdminActionRole = "org-admin"): Promise<void> {
  const user = verifiedUser(req);
  if (!user || user.via !== "session") throw new HttpError(403, "browser-session-required");
  const raw = req.headers[ADMIN_PASSKEY_HEADER];
  let proof: PasskeyProof | undefined;
  try {
    proof = typeof raw === "string" ? PasskeyProof.parse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))) : undefined;
  } catch {
    proof = undefined;
  }
  if (!proof) throw new HttpError(403, "admin-passkey-required", undefined, { action, target, role, names: await namesIn(target, user.orgId) });
  try {
    await deviceCall("admin-confirm", { orgId: user.orgId ?? "-", userId: user.userId }, { ...proof, action, target, ...(role === "agent-admin" ? { role } : {}) });
  } catch (err) {
    if (err instanceof DataPlaneError && err.status < 500) throw new HttpError(403, err.reason ?? "admin-passkey-invalid");
    if (err instanceof DataPlaneError) throw new HttpError(503, "Couldn't reach Claw. Try again.");
    throw err;
  }
}

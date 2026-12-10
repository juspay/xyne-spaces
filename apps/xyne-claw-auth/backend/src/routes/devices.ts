/**
 * The user's passkeys and devices (xyne-claw-encryption devices.rs). The data plane keeps them
 * and checks every signature; claw-auth only says who the user is and relays what their browser
 * produced (a WebAuthn credential or assertion, a device signature, Spaces' vouch for a first
 * passkey), unread.
 *
 *   POST /devices/challenge { purpose: "register" | "approve" | "approve-link", devicePublicKey?, label?,
 *        requestId?, code? }  approve-link: the browser approving a desktop app's link request with
 *        the code the person typed; the data plane binds the challenge to the request's key
 *   POST /devices/register  { challenge, credential, name?, spacesVouch? | deviceSignature? }
 *   POST /devices/approve   { challenge, assertion }  → { deviceId, expiresAt }
 *   POST /devices/list      → { passkeys, devices, delegations }
 *   POST /devices/revoke    { deviceId | delegationId | all: true } | { passkeyId, deviceSignature }
 *   POST /devices/delegate  { deviceSignature }       → { delegationId, expiresAt }
 *   POST /devices/delegate-connection         { deviceSignature }  a standing grant on one connection
 *        for one feature ("whatsapp" | "gmail-inbox" | "app-connectors" | "automation-approve"),
 *        signed { op: "delegate-connection", server, feature, until? }
 *   POST /devices/connection-delegations      → the user's connection grants
 *   POST /devices/revoke-connection-delegation { server, feature, deviceSignature? } (removing a
 *        grant needs no signature)
 *   POST /devices/link-request { devicePublicKey, label, platform, selfSignature } → { requestId, code, expiresAt }
 *        the desktop app (no passkey there) asks to be approved from the browser
 *   POST /devices/link-get     { requestId }                 → { label, platform, createdAt, expiresAt }
 *   POST /devices/link-redeem  { requestId, selfSignature }  → { status: "pending" } | { status: "approved", deviceId, expiresAt }
 *        selfSignature: `<base64url(payload)>.<base64url(r || s)>` with the new device's key
 *
 * Spaces calls revoke { all: true } for the user on logout and deactivation. Before a register
 * challenge, claw-auth binds the user's Claw id to them in Spaces (on their own session), so
 * Spaces' first-passkey vouch can name it.
 *
 * Callers: the user's browser session, for every op; a Spaces delegation token, for revoke only.
 * Nothing else names the user here: a run token (the Claw runtime, acting in a run) could
 * otherwise revoke all of the user's devices and scheduled-job delegations.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { CONNECTION_FEATURES, DataPlaneError, deviceCall } from "../lib/data-plane.js";
import { bindClawUserInSpaces, SpacesAgentError } from "../lib/spaces-agent-client.js";
import { verifiedUser } from "../middleware/require-auth.js";
import { createLogger } from "../logger.js";
import { errMsg } from "../lib/errors.js";

const log = createLogger("devices");
const router: Router = Router();

// What each op relays; anything else in the body is dropped. WebAuthn blobs are checked for
// shape only (as device.ts sends them); the data plane verifies them.
const str = z.string().optional();
const b64 = z.base64url();
const BODIES: Record<string, z.ZodType<Record<string, unknown>>> = {
  challenge: z.object({
    purpose: z.enum(["register", "approve", "approve-link"]),
    devicePublicKey: b64.optional(),
    label: str,
    requestId: str,
    code: str,
  }),
  register: z.object({
    challenge: b64,
    credential: z.object({ id: b64, clientDataJSON: b64, attestationObject: b64 }),
    name: str,
    spacesVouch: str,
    deviceSignature: str,
  }),
  approve: z.object({
    challenge: b64,
    assertion: z.object({ id: b64, clientDataJSON: b64, authenticatorData: b64, signature: b64 }),
  }),
  list: z.object({}),
  revoke: z.object({ deviceId: str, delegationId: str, all: z.literal(true).optional(), passkeyId: str, deviceSignature: str }),
  delegate: z.object({ deviceSignature: z.string() }),
  "delegate-connection": z.object({ deviceSignature: z.string() }),
  "connection-delegations": z.object({}),
  "revoke-connection-delegation": z.object({ server: z.string().min(1).max(64), feature: z.enum(CONNECTION_FEATURES), deviceSignature: str }),
  "link-request": z.object({ devicePublicKey: b64, label: z.string(), platform: z.string(), selfSignature: z.string() }),
  "link-get": z.object({ requestId: z.string() }),
  "link-redeem": z.object({ requestId: z.string(), selfSignature: z.string() }),
};

const ReasonCode = z.string().regex(/^[\w-]+$/);

router.post("/:op", async (req: Request<{ op: string }>, res: Response) => {
  const { op } = req.params;
  const schema = Object.hasOwn(BODIES, op) ? BODIES[op] : undefined;
  const user = verifiedUser(req);
  if (!schema) {
    res.status(404).json({ success: false, error: "Not found" });
    return;
  }
  if (!user) {
    res.status(401).json({ success: false, error: "Authentication required" });
    return;
  }
  if (!(user.via === "session" || (user.via === "delegation" && op === "revoke"))) {
    res.status(403).json({ success: false, error: "browser-session-required" });
    return;
  }
  const body = schema.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ success: false, error: "invalid-body" });
    return;
  }
  try {
    // A first passkey needs Spaces' vouch to name this Claw user id: bind it to the person first,
    // on their own Spaces session (the vouch is asked for right after this challenge).
    if (op === "challenge" && body.data["purpose"] === "register") {
      const bound = await bindInSpaces(req, user.userId);
      if (bound) {
        res.status(bound.status).json({ success: false, error: bound.error });
        return;
      }
    }
    res.json({ success: true, data: await deviceCall(op, { orgId: user.orgId ?? "-", userId: user.userId }, body.data) });
  } catch (err) {
    const status = err instanceof DataPlaneError && err.status < 500 ? err.status : 502;
    if (status >= 500) log.error(`[devices] ${op}: ${errMsg(err)}`);
    // The data plane's reason (e.g. "user-not-verified", "no-passkey") tells the browser what to do next.
    const reason = (err instanceof DataPlaneError && ReasonCode.safeParse(err.reason).data) || "failed";
    res.status(status).json({ success: false, error: status >= 500 ? "Device service unavailable" : reason });
  }
});

/**
 * Bind `clawUserId` in Spaces (lib/spaces-agent-client.ts). Only "bound to another person" stops
 * the challenge. Anything else (no fresh sign-in, Spaces down) goes on: a first passkey then
 * fails at the vouch, which asks for the same sign-in, and a later one (device-signed) doesn't
 * need Spaces at all.
 */
async function bindInSpaces(req: Request, clawUserId: string): Promise<{ status: number; error: string } | null> {
  const cookie = req.headers.cookie;
  if (!cookie) return null;
  const workspaceId = /(?:^|;\s*)xyne_last_workspace=([^;]*)/.exec(cookie)?.[1];
  try {
    await bindClawUserInSpaces(cookie, workspaceId ? decodeURIComponent(workspaceId) : undefined, clawUserId);
  } catch (err) {
    if (err instanceof SpacesAgentError && err.status === 409) {
      log.warn(`[devices] claw-user-binding: ${clawUserId} is bound to another person in Spaces`);
      return { status: 409, error: "bound-to-another-person" };
    }
    log.warn(`[devices] claw-user-binding skipped: ${errMsg(err)}`);
  }
  return null;
}

export const devicesRouter: Router = router;

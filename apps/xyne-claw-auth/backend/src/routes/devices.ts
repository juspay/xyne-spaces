/**
 * The user's passkeys and devices (xyne-claw-encryption devices.rs). The data plane keeps them
 * and checks every signature; claw-auth only says who the user is and relays what their browser
 * produced (a WebAuthn credential or assertion, Spaces' vouch for a first passkey), unread.
 *
 *   POST /devices/challenge { purpose: "register" | "approve" | "admin" | "agent-admin" | "org-admin" | "org-address"
 *                             | "agent-grant" | "llm-endpoint" | "add-passkey" | "remove-passkey" | "passkeys-reset"
 *                             | "revoke" | "delegate" | "delegate-connection" | "share",
 *                             devicePublicKey?, label?, action?, target?, agent?, grants?, origin?,
 *                             passkey?, delegation?, share? }  ("admin", "agent-admin" and "org-address":
 *                             lib/admin-passkey.ts; the admin route that needs it, not the browser,
 *                             confirms it. "share": sent back with the request that shares the key.
 *                             "org-admin" and "agent-grant": confirmed by admins-change
 *                             (or push-allowed-change) and agent-grants-change)
 *   POST /devices/register  { challenge, credential, name?, spacesVouch | approval }: a first passkey
 *                             with Spaces' vouch → { emailCode: { id, sentTo } }, saved once its code
 *                             is confirmed; another with one the user has (`approval`: { challenge,
 *                             assertion }, "add-passkey" challenge) → { passkeyId }
 *   POST /devices/register-confirm { id, code } → { passkeyId }
 *   POST /devices/register-resend  { id }       → { sentTo }
 *   POST /devices/passkeys-reset   { target, challenge, assertion }: an org admin clears a member's
 *                             passkeys with their own, so the member can set one up again
 *   POST /devices/approve   { challenge, assertion }  → { deviceId, expiresAt }
 *   POST /devices/list      → { passkeys, devices, delegations }
 *   POST /devices/agent-grants { agent? } → { grants: [{ agent, server, credential, approvedBy, approvedAt }] }:
 *                             others' credentials approved for the org's agents, or one agent's
 *   POST /devices/agent-grants-change { action: "agent-grant-add" | "agent-grant-remove", agent, grants:
 *                             [{ server, credential }], challenge, assertion } → { grants }: an org admin
 *                             grants others' connections to an agent (or the org's own to every
 *                             agent, "*") with their passkey
 *                             ("agent-grant" challenge); the data plane checks the admin
 *   POST /devices/admins    → { admins: [{ user, addedBy, addedAt }] }: the user's org's admins
 *   POST /devices/admins-change { action: "org-admin-add" | "org-admin-remove", target (or
 *        "org-admin-add-list", targets), challenge,
 *                             assertion } → { admins }: an admin adds or removes one admin of their
 *                             org with their passkey. The data plane keeps the list; claw-auth's
 *                             roles don't count.
 *   POST /devices/push-allowed → { entries: [{ entry, addedBy, addedAt }] }: whose runs may push from a
 *                             sandbox in the user's org, an entry being an address or "*@domain"
 *   POST /devices/push-allowed-change { action: "push-allow" | "push-disallow", target, challenge,
 *                             assertion } → { entries }: an org admin adds or removes one entry with
 *                             their passkey ("org-admin" challenge); the data plane checks the entry
 *                             and the admin
 *   POST /devices/sandbox-repos → { profiles: [{ profile, template, repos, addedBy, addedAt }] }: the
 *                             sandbox profiles that list repos the user's org has
 *   POST /devices/sandbox-repos-change { action: "sandbox-repo-add" | "sandbox-repo-remove", target,
 *                             challenge, assertion } → { profiles }: an org admin adds or removes one
 *                             with their passkey ("org-admin" challenge). target: "<profile> <template>
 *                             <repo>..." for add, "<profile>" for remove; the data plane checks it
 *   POST /devices/llm-endpoints → { endpoints: [{ origin, approvedBy, approvedAt }] }: the custom LLM
 *                             endpoints the user's org's admins approved
 *   POST /devices/llm-endpoints-change { action: "llm-endpoint-add" | "llm-endpoint-remove", origin,
 *                             challenge, assertion } → { endpoints }: an org admin adds or removes one
 *                             with their passkey ("llm-endpoint" challenge). The data plane keeps the
 *                             list and checks it on every model call; claw-auth's llm_endpoints rows
 *                             are only the request queue (lib/llm-endpoints.ts).
 *   POST /devices/revoke    { target | passkeyId, challenge, assertion } | { spacesRevoke }: with the
 *                             user's passkey, or everything on Spaces' signed word
 *   POST /devices/delegate  { delegation: { agent, job, task, context?, workspace?, label?, until }, challenge,
 *                             assertion } → { delegationId }: one scheduled job
 *   POST /devices/delegate-connection         { delegation: { server, feature, until }, challenge,
 *        assertion }: a standing grant on one connection for one feature ("gmail-inbox"
 *        | "app-connectors" | "automation-approve"). Both end at most 90 days ahead.
 *   POST /devices/connection-delegations      → the user's connection grants
 *
 * Spaces calls revoke { spacesRevoke } for the user on logout and deactivation. Before a register
 * challenge, claw-auth binds the user's Claw id to them in Spaces (on their own session), so
 * Spaces' first-passkey vouch can name it.
 *
 * Callers: the user's browser session, for every op; a Spaces delegation token, for revoke only.
 * Nothing else names the user here: a run token (the Claw runtime, acting in a run) has no
 * say over the user's devices and scheduled-job delegations. The data plane is told
 * only the caller's own user and org; which of their devices or delegations a body id names is
 * the data plane's to check. An `agent` must be an agent of the caller's org.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { prisma } from "../db.js";
import { DataPlaneError, deviceCall } from "../lib/data-plane.js";
import { bindClawUserInSpaces, SpacesAgentError } from "../lib/spaces-agent-client.js";
import { clawSessionToken } from "../lib/spaces-session.js";
import { verifiedUser } from "../middleware/require-auth.js";
import { forgetOrgAdmins } from "../middleware/agent-acl.js";
import { MAX_LIST } from "../lib/admin-passkey.js";
import { forgetLlmEndpoints } from "../lib/llm-endpoints.js";
import { forgetSandboxProfiles, sandboxProfileProblem } from "../lib/sandbox-repo-configs.js";
import { createLogger } from "../logger.js";
import { errMsg } from "../lib/errors.js";
import { guard, type Check } from "../acl/guard.js";
import { EVERY_AGENT } from "../lib/agent-grants.js";
import { member } from "../acl/policies/org.js";
import { orgAgent } from "../acl/policies/agent.js";
import { principalOf, type Principal, type PersonPrincipal } from "../acl/principal.js";

const log = createLogger("devices");
const router: Router = Router();

// What each op relays; anything else in the body is dropped. WebAuthn blobs are checked for
// shape only (as device.ts sends them); the data plane verifies them.
const str = z.string().optional();
const b64 = z.base64url();
const Assertion = z.object({ id: b64, clientDataJSON: b64, authenticatorData: b64, signature: b64 });
// Someone else's connections granted to an agent (plane/grants.rs `grant_fields` checks them).
const Grants = z.array(z.object({ server: z.string().min(1).max(128), credential: z.string().min(1).max(160) }).strict()).min(1).max(100);
const GrantAction = z.enum(["agent-grant-add", "agent-grant-remove"]);
// A custom LLM endpoint's origin (plane/endpoints.rs `origin` checks it).
const Origin = z.string().min(1).max(256);
// What the passkey approves for a scheduled job or a connection (devices.rs `delegation_hash`): relayed
// whole, so a field added there isn't dropped here and the approval still matches.
const Delegation = z.record(z.string().max(32), z.union([z.string().max(256), z.number()]));
// A model key copied to a shared row (devices.rs `share_hash`).
const Share = z.object({ from: z.string().max(256), fromAgent: z.string().max(128).optional(), to: z.string().max(256) }).strict();
// A sandbox profile's target names every repo of it; any other target is short.
const MAX_TARGET = 8192;
// Several people made admins with one approval (plane/admins.rs).
const UserIds = z.array(z.string().min(1).max(128)).min(1).max(MAX_LIST);
const Proof = { challenge: b64, assertion: Assertion };
const BODIES: Record<string, z.ZodType<Record<string, unknown>>> = {
  challenge: z.object({
    purpose: z.enum(["register", "approve", "admin", "agent-admin", "org-admin", "org-address", "agent-grant", "llm-endpoint", "add-passkey", "remove-passkey", "passkeys-reset", "revoke", "delegate", "delegate-connection", "share"]),
    devicePublicKey: b64.optional(),
    label: str,
    action: z.string().regex(/^[a-z-]{1,64}$/).optional(),
    target: z.string().min(1).max(MAX_TARGET).optional(),
    targets: UserIds.optional(),
    agent: z.string().min(1).max(128).optional(),
    grants: Grants.optional(),
    origin: Origin.optional(),
    passkey: b64.max(1024).optional(),
    delegation: Delegation.optional(),
    share: Share.optional(),
  }),
  register: z.object({
    challenge: b64,
    credential: z.object({ id: b64, clientDataJSON: b64, attestationObject: b64 }),
    name: str,
    spacesVouch: str,
    approval: z.object(Proof).optional(),
  }),
  "register-confirm": z.object({ id: z.string().max(64), code: z.string().regex(/^\d{6}$/) }),
  "register-resend": z.object({ id: z.string().max(64) }),
  "passkeys-reset": z.object({ target: z.string().min(1).max(128), ...Proof }),
  approve: z.object({ challenge: b64, assertion: Assertion }),
  list: z.object({}),
  admins: z.object({}),
  "agent-grants": z.object({ agent: z.string().min(1).max(128).optional() }),
  "agent-grants-change": z.object({ action: GrantAction, agent: z.string().min(1).max(128), grants: Grants, challenge: b64, assertion: Assertion }),
  "llm-endpoints": z.object({}),
  "llm-endpoints-change": z.object({ action: z.enum(["llm-endpoint-add", "llm-endpoint-remove"]), origin: Origin, challenge: b64, assertion: Assertion }),
  "admins-change": z.union([
    z.object({ action: z.enum(["org-admin-add", "org-admin-remove"]), target: z.string().min(1).max(128), ...Proof }),
    z.object({ action: z.literal("org-admin-add-list"), targets: UserIds, ...Proof }),
  ]),
  "push-allowed": z.object({}),
  "push-allowed-change": z.object({ action: z.enum(["push-allow", "push-disallow"]), target: z.string().min(1).max(254), challenge: b64, assertion: Assertion }),
  "sandbox-repos": z.object({}),
  "sandbox-repos-change": z.object({ action: z.enum(["sandbox-repo-add", "sandbox-repo-remove"]), target: z.string().min(1).max(MAX_TARGET), challenge: b64, assertion: Assertion }),
  revoke: z.union([
    z.object({ spacesRevoke: z.string().min(1).max(4096) }),
    z.object({ passkeyId: z.string().min(1).max(512), ...Proof }),
    z.object({ target: z.string().min(1).max(256), ...Proof }),
  ]),
  delegate: z.object({ delegation: Delegation, ...Proof }),
  "delegate-connection": z.object({ delegation: Delegation, ...Proof }),
  "connection-delegations": z.object({}),
};

const ReasonCode = z.string().regex(/^[\w-]+$/);

/** A browser session with an org to act in, for every op; a Spaces delegation token for revoke only, also for one who has left their org. */
function browserOrRevoke(p: Principal, req: Request): boolean {
  const via = verifiedUser(req)?.via;
  return via === "delegation" ? p.kind === "user" && req.params["op"] === "revoke" : via === "session" && member(p);
}

/** The person and their org: the one they act in, else the one their account is in (a revoke by one who has left it). */
async function personAndOrg(req: Request): Promise<{ userId: string; orgId: string } | null> {
  const p = principalOf(req) as PersonPrincipal;
  const orgId = p.orgId ?? (await prisma.user.findUnique({ where: { id: p.userId }, select: { orgId: true } }))?.orgId;
  return orgId ? { userId: p.userId, orgId } : null;
}

/** An agent of the caller's org, or every one of them (a grant of the org's own login). */
const grantedAgent: Check = (p, id) => id === EVERY_AGENT || orgAgent(p, id);

router.post("/:op", guard({ who: ["user"], body: { agent: grantedAgent }, check: browserOrRevoke }), async (req: Request<{ op: string }>, res: Response) => {
  const { op } = req.params;
  const schema = Object.hasOwn(BODIES, op) ? BODIES[op] : undefined;
  if (!schema) {
    res.status(404).json({ success: false, error: "Not found" });
    return;
  }
  const body = schema.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ success: false, error: "invalid-body" });
    return;
  }
  try {
    const user = await personAndOrg(req);
    if (!user) {
      res.status(404).json({ success: false, error: "Not found" });
      return;
    }
    // Before the passkey is asked for, too: a profile is added as it is.
    if (body.data["action"] === "sandbox-repo-add") {
      const problem = await sandboxProfileProblem(user.orgId, String(body.data["target"]));
      if (problem) {
        res.status(400).json({ success: false, error: problem });
        return;
      }
    }
    // A first passkey needs Spaces' vouch to name this Claw user id: bind it to the person first,
    // on their own Spaces session (the vouch is asked for right after this challenge).
    if (op === "challenge" && body.data["purpose"] === "register") {
      const bound = await bindInSpaces(req, user.userId);
      if (bound) {
        res.status(bound.status).json({ success: false, error: bound.error });
        return;
      }
    }
    const data = await deviceCall(op, { orgId: user.orgId, userId: user.userId }, body.data);
    // The org's admins changed: claw-auth's kept copy of the list (agent-acl.ts) is stale.
    if (op === "admins-change") forgetOrgAdmins(user.orgId);
    if (op === "llm-endpoints-change") forgetLlmEndpoints(user.orgId);
    if (op === "sandbox-repos-change") forgetSandboxProfiles(user.orgId);
    res.json({ success: true, data });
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
 * the challenge. Anything else (no Spaces session, Spaces down) goes on: a first passkey then
 * fails at the vouch, which asks for the same sign-in, and a later one (approved with a passkey) doesn't
 * need Spaces at all.
 */
async function bindInSpaces(req: Request, clawUserId: string): Promise<{ status: number; error: string } | null> {
  const clawSession = clawSessionToken(req);
  if (!clawSession) return null;
  try {
    await bindClawUserInSpaces(clawSession, clawUserId);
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

/**
 * 
 * Human explanation : 
 * 
 */

/**
 * The user's device key (xyne-claw-encryption src/plane/devices.rs), the browser's side, shared by
 * the Claw frontend and the dashboard's Ask AI. Browser-only, like transit.ts.
 *
 *   passkey  registered from this browser (WebAuthn) when the user has none; its public key is
 *            kept by the data plane, never by claw-auth. The first one also needs Spaces' vouch
 *            for that passkey (POST /api/claw-agents/passkey-vouch, straight to Spaces) and the
 *            code the data plane emails (code-dialog.ts). Another one, or removing one, needs a
 *            passkey the user has. So does letting a scheduled job or a connection work without
 *            a browser.
 *   device   a non-extractable P-256 key in IndexedDB, approved once with a passkey; it then
 *            signs silently until it expires (30 days).
 *   signing  starting a run (`x-claw-device-signature`) and opening history:
 *            `<deviceId>.<base64url(payload)>.<base64url(r || s)>`, payload `{ v: 1, op, exp,
 *            nonce, … }`, checked by the data plane, so claw-auth can't act in the user's name.
 *
 *   desktop  Electron can't use passkeys, so its device key is approved in the user's browser:
 *            the app makes the key (approveElsewhere) and opens the approval page with the public
 *            half in the link's fragment, so it reaches the page without passing through a server.
 *            The page has the user type the code the app shows (deviceCode), approves that key (approveOther), and the app finds
 *            itself in the device list.
 *
 * Always required: there is no unsigned path. Without an approved device (no WebAuthn; the
 * prompt cancelled) a run or history open fails with an HttpError.
 *
 * Approving needs `navigator.credentials` (a page); signing works anywhere, a worker too.
 */
import { z } from "zod";
import { canonicalJson } from "../src/mcp/canonical-json";
import { hasAnyMarker, isTextMarker } from "../src/text-refs";
import { b64url, CryptoKeySchema, enc, fetchData, HttpError, keySlot, randomB64url, unb64url } from "./util";
import { promptForCode } from "./code-dialog";
import { aesSeal, sealingKey } from "./sealed-box";
import { chatCommand } from "../src/task-command-names";

export { HttpError, canonicalJson };

/** Approve again when less than this is left, so a run never starts on a key about to lapse. */
const RENEW_BEFORE_SECONDS = 60 * 60;
const SIGNATURE_SECONDS = 120;
/** How often ensureDevice asks whether this browser's device is still approved (revoked elsewhere, logout). */
const RECHECK_MS = 10 * 60 * 1000;

type DeviceOp =
  | "challenge" | "register" | "register-confirm" | "register-resend" | "passkeys-reset" | "approve" | "list" | "revoke" | "delegate"
  | "delegate-connection" | "connection-delegations" | "admins" | "admins-change" | "agent-grants" | "agent-grants-change"
  | "llm-endpoints" | "llm-endpoints-change" | "push-allowed" | "push-allowed-change"
  | "sandbox-repos" | "sandbox-repos-change";
/** claw-auth's /devices/:op, its `data` checked against `schema`; rejects with an HttpError. */
type DeviceApi = <S extends z.ZodType>(op: DeviceOp, body: Record<string, unknown>, schema: S) => Promise<z.output<S>>;
type User = { name: string; displayName?: string };
/** Spaces' vouch for a first passkey (`attestedHash`) and its register challenge; rejects with HttpError "sign-in-again". */
export type SpacesVouch = (challenge: string, passkey: string) => Promise<string>;

/** Why setting up a passkey stopped, in words, by reason code. */
export const PASSKEY_SETUP_FAILURES = {
  "code-expired": "The emailed code ran out. Try again to get a new one.",
  "too-many-codes": "Too many codes were sent. Try again in an hour.",
  "email-not-sent": "The email with your code couldn't be sent. Try again.",
  "passkey-exists": "That device already has one of your passkeys.",
  "vouch-no-email": "Your Spaces account has no email to send a code to. Ask your admin.",
  "vouch-wrong-email": "Your email changed since you last used a passkey. Ask an admin to reset your passkeys.",
  "vouch-wrong-person": "This Claw account is linked to a different Spaces person. Ask your admin.",
} as const;

/** This browser's device as kept in IndexedDB. */
const StoredDevice = z.object({ id: z.string(), privateKey: CryptoKeySchema, expiresAt: z.number() });
type StoredDevice = z.infer<typeof StoredDevice>;
const VouchReply = z.object({ spacesVouch: z.string().min(1) });
const VouchFailure = z.object({ error: z.string() });
/** Set when a first passkey waits for the code emailed to `sentTo`. */
const Registered = z.object({ emailCode: z.object({ id: z.string(), sentTo: z.string() }).optional() });
const Challenge = z.object({ challenge: z.string(), nonce: z.string().optional(), credentialIds: z.array(z.string()).default([]) });

/**
 * The challenge a passkey signs to approve something (the data plane's devices.rs
 * bound_challenge): base64url SHA-256 of `claw-webauthn/v1`, the purpose, what it approves and
 * the nonce, one per line. Computed here from this browser's own values: a device key or admin
 * action that claw-auth put in the request makes another challenge, so Touch ID never signs it.
 */
type BoundPurpose =
  | "approve" | "admin" | "org-admin" | "org-address" | "agent-grant" | "llm-endpoint"
  | "add-passkey" | "remove-passkey" | "passkeys-reset" | "revoke" | "delegate" | "delegate-connection" | "share";

export async function boundChallenge(purpose: BoundPurpose, approved: string[], nonce: string): Promise<string> {
  const text = ["claw-webauthn/v1", purpose, ...approved, nonce].join("\n");
  return b64url(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

/** The challenge to sign: ours, and only if the data plane's is the same. */
export async function ownChallenge(c: z.output<typeof Challenge>, purpose: BoundPurpose, approved: string[]): Promise<string> {
  if (!c.nonce || approved.some((v) => /[\r\n]/.test(v))) throw new HttpError(400, "challenge-not-bound");
  const ours = await boundChallenge(purpose, approved, c.nonce);
  if (ours !== c.challenge) throw new HttpError(400, "challenge-not-bound");
  return ours;
}
const Approved = z.object({ deviceId: z.string(), expiresAt: z.number() });
/** The user's passkeys, approved browsers and delegations (Settings → Devices). */
export const DeviceList = z.object({
  passkeys: z.array(z.object({ id: z.string(), name: z.string(), createdAt: z.number() })),
  devices: z.array(z.object({ id: z.string(), label: z.string(), createdAt: z.number(), expiresAt: z.number() })),
  // A scheduled job allowed to run without a browser, until `until` (unix s) or revoked.
  delegations: z.array(z.object({ id: z.string(), agent: z.string(), job: z.string(), label: z.string(), until: z.number(), createdAt: z.number() })),
});
export type DeviceList = z.infer<typeof DeviceList>;
/**
 * What a connection delegation lets run without this browser: WhatsApp writes, the Gmail inbox
 * worker, artifact-app connectors, or others in the org approving the owner's automation writes.
 */
export type ConnectionFeature = "whatsapp" | "gmail-inbox" | "app-connectors" | "automation-approve";
const ConnectionDelegation = z.object({
  server: z.string(),
  feature: z.string(),
  createdAt: z.number().optional(),
  until: z.number().optional(),
});
export type ConnectionDelegation = z.infer<typeof ConnectionDelegation>;
/** The data plane's list, as an array or `{ delegations }`. */
const ConnectionDelegationList = z
  .union([z.array(ConnectionDelegation), z.object({ delegations: z.array(ConnectionDelegation) })])
  .transform((v) => (Array.isArray(v) ? v : v.delegations));
/** A scheduled job to approve: its agent, id, and the exact task and context it will run with. */
export type ScheduledJob = { agentId: string; jobId: string; task: string; context?: string; workspaceId?: string; label?: string };

const slot = keySlot("xyne-claw-device", StoredDevice);
let checkedAt = 0;
let approving: Promise<void> | undefined;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** A SpacesVouch from the Spaces backend at `spacesUrl`, with the browser's Spaces session. */
export function spacesVouch(spacesUrl: string): SpacesVouch {
  return async (challenge, passkey) => {
    const res = await fetch(`${spacesUrl}/api/claw-agents/passkey-vouch`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challenge, passkey }),
    });
    const json: unknown = await res.json().catch(() => ({}));
    const ok = res.ok && VouchReply.safeParse(json);
    if (ok && ok.success) return ok.data.spacesVouch;
    throw new HttpError(res.status, VouchFailure.safeParse(json).data?.error ?? "failed");
  };
}

async function stored(): Promise<StoredDevice | undefined> {
  const d = await slot.get().catch(() => undefined);
  return d && d.expiresAt > nowSeconds() ? d : undefined;
}

/** This browser's approved device, when it has one. */
export async function currentDevice(): Promise<{ id: string; expiresAt: number } | undefined> {
  const d = await stored();
  return d ? { id: d.id, expiresAt: d.expiresAt } : undefined;
}

/** Forget this browser's device (after a revoke or logout). */
export async function forgetDevice(): Promise<void> {
  await Promise.all([slot, pendingSlot].map((s) => s.clear().catch(() => undefined)));
}

function label(): string {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  // Order matters: Edge, Opera and Samsung say Chrome/; Chrome says Safari/.
  const browser =
    /Edg(e|A|iOS)?\//.test(ua) ? "Edge"
    : /OPR\//.test(ua) ? "Opera"
    : /SamsungBrowser\//.test(ua) ? "Samsung Internet"
    : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
    : /Firefox\/|FxiOS\//.test(ua) ? "Firefox"
    : /Safari\//.test(ua) ? "Safari"
    : "Browser";
  // iPadOS reports itself as a Mac; a touch screen gives it away.
  const iPad = /Macintosh/.test(ua) && typeof navigator !== "undefined" && navigator.maxTouchPoints > 1;
  // iOS and Android before macOS and Linux: their user agents say "Mac OS X" and "Linux".
  const os =
    /iPhone|iPad/.test(ua) || iPad ? "iOS"
    : /Android/.test(ua) ? "Android"
    : /Mac OS X/.test(ua) ? "macOS"
    : /Windows/.test(ua) ? "Windows"
    : /CrOS/.test(ua) ? "ChromeOS"
    : /Linux/.test(ua) ? "Linux"
    : "";
  return os ? `${browser} on ${os}` : browser;
}

type NewPasskey = { challenge: string; name: string; credential: { id: string; clientDataJSON: string; attestationObject: string } };

/** A new passkey as its approvals name it: SHA-256 hex of its attestation object. */
async function attestedHash(p: NewPasskey): Promise<string> {
  return sha256HexBytes(unb64url(p.credential.attestationObject));
}

/** Make a passkey for the user on this device or one they pick, other than those in `exclude`. */
async function createPasskey(api: DeviceApi, user: User, exclude: string[] = []): Promise<NewPasskey> {
  // ask claw data plane to create a challenge for registering a new pass key
  const c = await api("challenge", { purpose: "register" }, Challenge);
  // this creates a new pass key by using the provider given by your os 
  // rp.id links it to your website so others cant use it
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: unb64url(c.challenge),
      rp: { name: "Xyne Claw", id: location.hostname },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: user.name, displayName: user.displayName ?? user.name },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { userVerification: "required", residentKey: "preferred" }, // Face ID / fingerprint / PIN required, not just a tap
      excludeCredentials: exclude.map((id) => ({ type: "public-key" as const, id: unb64url(id) })),
      attestation: "none", // don't ask which device made it; we don't check device make or model
      timeout: 120_000,  // the prompt stays open for 2 minutes
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new HttpError(400, "passkey-cancelled");
  const r = cred.response as AuthenticatorAttestationResponse;
  return { challenge: c.challenge, name: label(), credential: { id: cred.id, clientDataJSON: b64url(r.clientDataJSON), attestationObject: b64url(r.attestationObject) } };
}

/**
 * Register the user's first passkey: vouched for by Spaces, then confirmed with the code the data
 * plane emails to the address Spaces named.
 */
async function registerPasskey(api: DeviceApi, user: User, vouch: SpacesVouch): Promise<void> {
  const made = await createPasskey(api, user);
  // After the prompt, not before: nothing more between the user's click and WebAuthn.
  const spacesVouch = await vouch(made.challenge, await attestedHash(made));
  const { emailCode } = await api("register", { ...made, spacesVouch }, Registered);
  if (!emailCode) return;
  const { id, sentTo } = emailCode;
  await promptForCode({
    sentTo,
    confirm: async (code) => void (await api("register-confirm", { id, code }, z.unknown())),
    resend: async () => void (await api("register-resend", { id }, z.unknown())),
  });
}

/** Whether this browser can use passkeys. Electron can't (no WebAuthn origin): its key is approved in a browser (approveElsewhere). */
export function hasPasskeys(): boolean {
  if (typeof PublicKeyCredential === "undefined" || typeof navigator === "undefined" || !navigator.credentials) return false;
  return !/\bElectron\//.test(navigator.userAgent);
}

/** A new device key: non-extractable, so it can only sign and is never read out; and its public half. */
async function newDeviceKey(): Promise<{ privateKey: CryptoKey; publicKey: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])) as CryptoKeyPair;
  return { privateKey: pair.privateKey, publicKey: b64url(await crypto.subtle.exportKey("raw", pair.publicKey)) };
}

/**
 * The user's passkey approving the device key `devicePublicKey` (registering their first passkey
 * when they have none): the device's id and when it expires (30 days). Call from a click.
 */
async function approveKey(api: DeviceApi, user: User, vouch: SpacesVouch, devicePublicKey: string, name: string): Promise<z.output<typeof Approved>> {
  return api("approve", await passkeyProof(api, user, vouch, "approve", { devicePublicKey, label: name }, [devicePublicKey]), Approved);
}

/** No I, L, O or U: letters and digits people don't mix up. */
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Rounds of PBKDF2 behind a code: about a tenth of a second, so keys can't be made by the million to match one. */
const CODE_ROUNDS = 1_000_000;

/** The code an app shows for its device key and the approval page asks for: 8 characters made from the key. */
export async function deviceCode(publicKey: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(publicKey), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode("claw-device-code/v1"), iterations: CODE_ROUNDS }, key, 64);
  return Array.from(new Uint8Array(bits), (b) => CODE_ALPHABET[b & 31]).join("");
}

/** A code as typed: any case, with or without spaces and dashes, O for 0 and I or L for 1. */
const typedCode = (s: string): string => s.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");

/** A device key as a link carries it: an uncompressed P-256 point. */
export function isDeviceKey(publicKey: string): boolean {
  if (!/^[A-Za-z0-9_-]{87}$/.test(publicKey)) return false;
  return unb64url(publicKey)[0] === 4;
}

/** The data plane's id for a device key (devices.rs `device_id`). */
const deviceId = async (publicKey: string): Promise<string> => `dev_${(await sha256Hex(publicKey)).slice(0, 32)}`;

/** How often, and for how long, an app asks whether its key was approved; and how long one answer may take. */
const APPROVAL_POLL_MS = 5_000;
const APPROVAL_WAIT_MS = 15 * 60 * 1000;
const LIST_TIMEOUT_MS = 10_000;
/** A key waiting longer than this is not offered for approval again: a new one is made. */
const PENDING_SECONDS = 60 * 60;

/** This app's key while it waits, kept so that a closed window or a restart doesn't lose it. */
const Pending = z.object({ privateKey: CryptoKeySchema, publicKey: z.string(), madeAt: z.number() });
const pendingSlot = keySlot("xyne-claw-device-pending", Pending);

/** This app's device key, waiting to be approved in a browser. */
export interface PendingDevice {
  publicKey: string;
  code: string;
  /** Resolves once the key is approved and kept. Rejects with HttpError "approval-timeout", or when `signal` aborts. */
  approved: (signal: AbortSignal) => Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** This app's key to approve in a browser, or null when it is approved already (from another window, or since). */
async function approveElsewhere(api: DeviceApi): Promise<PendingDevice | null> {
  let pending = await pendingSlot.get().catch(() => undefined);
  if (!pending || nowSeconds() - pending.madeAt > PENDING_SECONDS) {
    pending = { ...(await newDeviceKey()), madeAt: nowSeconds() };
    await pendingSlot.put(pending).catch(() => undefined);
  }
  const { privateKey, publicKey } = pending;
  const id = await deviceId(publicKey);

  /** Whether the data plane lists this key, or the one another window got approved; this one is then kept. */
  const listed = async (): Promise<boolean> => {
    // A list that fails or doesn't answer (offline for a moment) is asked for again.
    const list = await Promise.race([api("list", {}, DeviceList).catch(() => null), sleep(LIST_TIMEOUT_MS)]);
    const device = list?.devices.find((d) => d.id === id);
    if (device) {
      await slot.put({ id, privateKey, expiresAt: device.expiresAt });
      await pendingSlot.clear().catch(() => undefined);
    }
    const kept = await stored();
    if (!kept || !list?.devices.some((d) => d.id === kept.id)) return false;
    checkedAt = Date.now();
    return true;
  };

  if (await listed()) return null;
  const approved = async (signal: AbortSignal): Promise<void> => {
    const until = Date.now() + APPROVAL_WAIT_MS;
    do {
      await sleep(APPROVAL_POLL_MS);
      signal.throwIfAborted();
      if (await listed()) return;
    } while (Date.now() < until);
    throw new HttpError(408, "approval-timeout");
  };
  return { publicKey, code: await deviceCode(publicKey), approved };
}

/**
 * Make sure this browser has an approved device key, asking for the user's passkey when it
 * doesn't (or it is about to expire), registering their first passkey if they have none. Call
 * from a page, on a user action. Rejects with HttpError "passkeys-unsupported" or
 * "passkey-cancelled" when it can't.
 */
function ensureDevice(api: DeviceApi, user: User, vouch: SpacesVouch, recheck = false): Promise<void> {
  approving ??= (async () => {
    // get the device record from the storage
    let kept = await stored();
    //  every 10 min, ask the server if this device was revoked; always when asked to (`recheck`:
    //  the user is approving because Claw just refused this browser)
    if (kept && (recheck || Date.now() - checkedAt > RECHECK_MS)) {
      const devices = (await api("list", {}, DeviceList).catch(() => null))?.devices;
      if (devices && !devices.some((d) => d.id === kept?.id)) {
        // server no longer lists it (revoked / logout / sign out everywhere): remove the device record from the storage
        await forgetDevice();
        kept = undefined;
      }
      if (devices) checkedAt = Date.now();
    }
    //  if device is valid for more than 1 more hour no need to get new device; an app can't renew here, so it keeps its device to the end
    if (kept && kept.expiresAt - nowSeconds() > (hasPasskeys() ? RENEW_BEFORE_SECONDS : 0)) return;
    // if device doesnt support passkey throw error .. claw doesnt work without passkey 
    if (!hasPasskeys()) throw new HttpError(400, "passkeys-unsupported");
    const { privateKey, publicKey } = await newDeviceKey();
    const out = await approveKey(api, user, vouch, publicKey, label());
    // save the device record: from now on the private key signs runs and history opens silently
    await slot.put({ id: out.deviceId, privateKey, expiresAt: out.expiresAt });
    // just approved, so no need to ask the server about revoke for another 10 min
    checkedAt = Date.now();
  })().finally(() => {
    approving = undefined;
  });
  return approving;
}

/** What a revoke ends: one browser, one scheduled job, one connection's grant, or everything. */
export type Revoke =
  | { deviceId: string }
  | { delegationId: string }
  | { server: string; feature: ConnectionFeature }
  | { all: true };

/** `ending` as the passkey approves it (the data plane's devices.rs `revoke_target`). */
function revokeTarget(ending: Revoke): string {
  if ("deviceId" in ending) return `device:${ending.deviceId}`;
  if ("delegationId" in ending) return `delegation:${ending.delegationId}`;
  if ("server" in ending) return `connection:${ending.server}:${ending.feature}`;
  return "all";
}

export type PasskeyProof = { challenge: string; assertion: { id: string; clientDataJSON: string; authenticatorData: string; signature: string } };

/**
 * The user's passkey approving, for `purpose`, a challenge asked for with `body` that must bind
 * exactly `approved` (computed here first; Touch ID every time, the device key is not used).
 * Registers a first passkey when the user has none, unless `vouch` is null. Call from a click.
 */
async function passkeyProof(api: DeviceApi, user: User, vouch: SpacesVouch | null, purpose: BoundPurpose, body: Record<string, unknown>, approved: string[]): Promise<PasskeyProof> {
  if (!hasPasskeys()) throw new HttpError(400, "passkeys-unsupported");
  const ask = () => api("challenge", { purpose, ...body }, Challenge);
  try {
    let c: z.output<typeof Challenge>;
    try {
      c = await ask();
    } catch (err) {
      if (!vouch || !(err instanceof HttpError && err.reason === "no-passkey")) throw err;
      await registerPasskey(api, user, vouch);
      c = await ask();
    }
    const challenge = await ownChallenge(c, purpose, approved);
    const cred = (await navigator.credentials.get({
      publicKey: {
        challenge: unb64url(challenge),
        rpId: location.hostname,
        allowCredentials: c.credentialIds.map((id) => ({ type: "public-key" as const, id: unb64url(id) })),
        userVerification: "required",
        timeout: 120_000,
      },
    })) as PublicKeyCredential | null;
    if (!cred) throw new HttpError(400, "passkey-cancelled");
    const r = cred.response as AuthenticatorAssertionResponse;
    return {
      challenge,
      assertion: { id: cred.id, clientDataJSON: b64url(r.clientDataJSON), authenticatorData: b64url(r.authenticatorData), signature: b64url(r.signature) },
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotAllowedError") throw new HttpError(400, "passkey-cancelled");
    throw err;
  }
}

/**
 * The admin's passkey approving one admin action on one target, for the `x-claw-admin-passkey`
 * header: base64url JSON { challenge, assertion }. The admin route sends it to the data plane,
 * which checks it and uses it once. Call from a click.
 */
async function adminPasskey(api: DeviceApi, user: User, vouch: SpacesVouch, action: string, target: string): Promise<string> {
  return passkeyHeader(await passkeyProof(api, user, vouch, "admin", { action, target }, [action, target]));
}

const passkeyHeader = (proof: PasskeyProof) => b64url(enc.encode(JSON.stringify(proof)));

/** Someone else's connection (`agent:<id>`, `global`, `subagent:<id>`) on a server, for an agent. */
export type AgentGrant = { server: string; credential: string };

/** Others' connections an org admin granted to the org's agents (plane/grants.rs). */
export const AgentGrantList = z.object({
  grants: z.array(z.object({ agent: z.string(), server: z.string(), credential: z.string(), approvedBy: z.string(), approvedAt: z.number() })),
});

/** An org's admins, as the data plane keeps them (claw-auth's roles don't count). */
export const OrgAdminList = z.object({ admins: z.array(z.object({ user: z.string(), addedBy: z.string(), addedAt: z.number() })) });
export const PushAllowedList = z.object({ entries: z.array(z.object({ entry: z.string(), addedBy: z.string(), addedAt: z.number() })) });
/** The sandbox profiles that list repos an org has; `repos` as host/owner/name. */
export const SandboxRepoList = z.object({
  profiles: z.array(z.object({ profile: z.string(), template: z.string(), repos: z.array(z.string()), addedBy: z.string(), addedAt: z.number() })),
});
export type SandboxRepoProfile = { profile: string; template: string; repos: string[] };
export const LlmEndpointList = z.object({ endpoints: z.array(z.object({ origin: z.string(), approvedBy: z.string(), approvedAt: z.number() })) });

/**
 * claw-auth's /devices at `baseUrl` (or a proxy of it); `vouch` asks Spaces for a first passkey.
 * `ensure` approves this browser (rejects when it can't); `list`, `revoke` and `delegate` back
 * Settings → Devices.
 */
export function deviceClient(baseUrl: string, vouch: SpacesVouch) {
  const api: DeviceApi = (op, body, schema) => fetchData(`${baseUrl}/${op}`, schema, body);
  const ensure = (user: User, opts: { recheck?: boolean } = {}) => ensureDevice(api, user, vouch, opts.recheck);
  // The passkey approves the SHA-256 of the whole delegation, computed here from what was asked for.
  const delegateWith = async (op: "delegate" | "delegate-connection", user: User, delegation: Record<string, unknown>) => {
    const proof = await passkeyProof(api, user, vouch, op, { delegation }, [await sha256Hex(canonicalJson(delegation))]);
    await api(op, { delegation, ...proof }, z.unknown());
  };
  const changeSandboxRepos = async (user: User, org: string, action: "sandbox-repo-add" | "sandbox-repo-remove", target: string) => {
    const proof = await passkeyProof(api, user, vouch, "org-admin", { action, target }, [org, action, target]);
    return api("sandbox-repos-change", { action, target, ...proof }, SandboxRepoList);
  };
  return {
    ensure,
    /** A new device key for this app, for the user to approve in a browser (approveOther). */
    approveElsewhere: () => approveElsewhere(api),
    /**
     * Approve another app's device key, from the link it opened: only when `code`, typed by the
     * user, is the one that app shows. Rejects with HttpError "wrong-code" otherwise. Call from a click.
     */
    approveOther: async (user: User, publicKey: string, code: string): Promise<void> => {
      if (!hasPasskeys()) throw new HttpError(400, "passkeys-unsupported");
      if (!isDeviceKey(publicKey) || typedCode(code) !== (await deviceCode(publicKey))) throw new HttpError(400, "wrong-code");
      await approveKey(api, user, vouch, publicKey, "Xyne desktop app");
    },
    list: () => api("list", {}, DeviceList),
    /** The `x-claw-admin-passkey` header value for one admin action on one target. */
    adminPasskey: (user: User, action: string, target: string) => adminPasskey(api, user, vouch, action, target),
    /**
     * That header's value for approving where one of the connectors of `org`, the user's org, goes
     * (`target`: connectorApprovalTarget). The passkey signs `org`, the action and `target`.
     */
    connectorAddressPasskey: async (user: User, org: string, target: string) => {
      const action = "mcp-connector-approve";
      return passkeyHeader(await passkeyProof(api, user, vouch, "org-address", { action, target }, [org, action, target]));
    },
    /** Grants of others' credentials in the user's org, or only `agentId`'s. */
    agentGrants: (agentId?: string) => api("agent-grants", agentId ? { agent: agentId } : {}, AgentGrantList),
    /**
     * Grant (`add`) or remove `grants` for `agentId` in `org`, the user's org, with the user's
     * passkey; they must be an org admin. The passkey signs the org, the change, the agent and the
     * grants' SHA-256, computed here from the grants shown to the user.
     */
    changeAgentGrants: async (user: User, org: string, change: "add" | "remove", agentId: string, grants: AgentGrant[]) => {
      const action = `agent-grant-${change}`;
      const sent = grants.map(({ server, credential }) => ({ server, credential }));
      const hash = await sha256Hex(canonicalJson(sent));
      const proof = await passkeyProof(api, user, vouch, "agent-grant", { action, agent: agentId, grants: sent }, [org, action, agentId, hash]);
      return api("agent-grants-change", { action, agent: agentId, grants: sent, ...proof }, AgentGrantList);
    },
    /** The admins of the user's org. */
    orgAdmins: () => api("admins", {}, OrgAdminList),
    /**
     * Add or remove `target` (a Claw user id) as an admin of `org`, the user's org, with the
     * user's passkey; they must be an admin. The passkey signs `org`, the change and `target`.
     * Returns the org's admins after it.
     */
    changeOrgAdmin: async (user: User, org: string, change: "add" | "remove", target: string) => {
      const action = `org-admin-${change}`;
      const proof = await passkeyProof(api, user, vouch, "org-admin", { action, target }, [org, action, target]);
      return api("admins-change", { action, target, ...proof }, OrgAdminList);
    },
    /** Whose runs may push from a sandbox in the user's org: addresses, and `*@domain` for a whole domain. */
    pushAllowed: () => api("push-allowed", {}, PushAllowedList),
    /**
     * Add or remove `entry` (trimmed, lowercase) on that list of `org`, the user's org, with the
     * user's passkey; they must be an admin. The passkey signs `org`, the change and `entry`.
     * Returns the list after it.
     */
    changePushAllowed: async (user: User, org: string, change: "add" | "remove", entry: string) => {
      const action = change === "add" ? "push-allow" : "push-disallow";
      const proof = await passkeyProof(api, user, vouch, "org-admin", { action, target: entry }, [org, action, entry]);
      return api("push-allowed-change", { action, target: entry, ...proof }, PushAllowedList);
    },
    /** The sandbox profiles that list repos the user's org has. */
    sandboxRepos: () => api("sandbox-repos", {}, SandboxRepoList),
    /** Add a profile (or replace it) in `org`; the passkey signs its template and every repo too. As changePushAllowed otherwise. */
    addSandboxRepos: (user: User, org: string, { profile, template, repos }: SandboxRepoProfile) =>
      changeSandboxRepos(user, org, "sandbox-repo-add", [profile, template, ...[...new Set(repos)].sort()].join(" ")),
    removeSandboxRepos: (user: User, org: string, profile: string) => changeSandboxRepos(user, org, "sandbox-repo-remove", profile),
    /** The custom LLM endpoints the user's org's admins approved. */
    llmEndpoints: () => api("llm-endpoints", {}, LlmEndpointList),
    /**
     * Add or remove `origin` (https://host) as a custom LLM endpoint of `org`, the user's org, with
     * the user's passkey; they must be an admin. The passkey signs `org`, the change and `origin`.
     * Returns the org's endpoints after it.
     */
    changeLlmEndpoint: async (user: User, org: string, change: "add" | "remove", origin: string) => {
      const action = `llm-endpoint-${change}`;
      const proof = await passkeyProof(api, user, vouch, "llm-endpoint", { action, origin }, [org, action, origin]);
      return api("llm-endpoints-change", { action, origin, ...proof }, LlmEndpointList);
    },
    /** Add another passkey, approved with one the user has: two prompts, from one click. */
    addPasskey: async (user: User) => {
      if (!hasPasskeys()) throw new HttpError(400, "passkeys-unsupported");
      const { passkeys } = await api("list", {}, DeviceList);
      try {
        const made = await createPasskey(api, user, passkeys.map((p) => p.id));
        const passkey = await attestedHash(made);
        const approval = await passkeyProof(api, user, vouch, "add-passkey", { passkey }, [passkey]);
        await api("register", { ...made, approval }, Registered);
      } catch (err) {
        if (err instanceof DOMException && err.name === "NotAllowedError") throw new HttpError(400, "passkey-cancelled");
        // The device chosen already holds one of the user's passkeys.
        if (err instanceof DOMException && err.name === "InvalidStateError") throw new HttpError(409, "passkey-exists");
        throw err;
      }
    },
    /** Remove a passkey and everything it approved, with one the user has (the same one will do). */
    removePasskey: async (user: User, passkeyId: string) => {
      const proof = await passkeyProof(api, user, vouch, "remove-passkey", { passkey: passkeyId }, [passkeyId]);
      await api("revoke", { passkeyId, ...proof }, z.unknown());
      // Removed, whatever this says; a device it can't check now is refused when next used.
      const [left, mine] = [await api("list", {}, DeviceList).catch(() => null), await currentDevice()];
      if (left && mine && !left.devices.some((d) => d.id === mine.id)) await forgetDevice();
    },
    /**
     * Clear every passkey of `target` (a Claw user id) in `org`, the user's org, so they can set
     * one up again, with the user's passkey; they must be an admin. `target` is emailed.
     */
    resetPasskeys: async (user: User, org: string, target: string) => {
      const proof = await passkeyProof(api, user, vouch, "passkeys-reset", { target }, [org, target]);
      await api("passkeys-reset", { target, ...proof }, z.unknown());
    },
    /** End one approval, or all of them, with the user's passkey. Call from a click. */
    revoke: async (user: User, ending: Revoke) => {
      const target = revokeTarget(ending);
      try {
        const proof = await passkeyProof(api, user, null, "revoke", { target }, [target]);
        await api("revoke", { target, ...proof }, z.unknown());
      } catch (err) {
        // No passkey left: nothing is approved any more, so there is nothing to end.
        if (!(err instanceof HttpError && err.reason === "no-passkey")) throw err;
      }
    },
    /**
     * Approve one scheduled job of `agentId` with the user's passkey: it may then start runs without a browser, only
     * with the task and context approved here, for 90 days or until revoked. A new approval for
     * the job replaces the old one, so renewing is approving again. Other runs with no browser
     * (Slack, WhatsApp, automations) are refused.
     */
    delegate: async (user: User, job: ScheduledJob) => {
      await delegateWith("delegate", user, await jobDelegation(job));
    },
    /**
     * Let `feature` use the user's `server` connection without this browser (WhatsApp, the
     * Gmail inbox, apps, others approving automation writes), approved with the user's passkey,
     * for 90 days or until revoked.
     */
    delegateConnection: async (user: User, { server, feature }: { server: string; feature: ConnectionFeature }) => {
      await delegateWith("delegate-connection", user, { server, feature, until: nowSeconds() + DELEGATION_SECONDS });
    },
    connectionDelegations: () => api("connection-delegations", {}, ConnectionDelegationList),
    /**
     * Copy the model key at `from` to the shared key claw-auth made for it (`step`), approved with
     * the user's passkey: the proof goes back with the share request, and the data plane copies
     * nothing without it. Rejects with CredentialPlaceError when `step` names another key.
     */
    approveShare: async (user: User, from: CredentialPlace, step: ShareStep): Promise<PasskeyProof> => {
      const share: KeyShare = { from: from.path, ...(from.agent ? { fromAgent: from.agent } : {}), to: `creds/shared/${step.sharedId}` };
      if (canonicalJson(share) !== canonicalJson(step.share)) throw new CredentialPlaceError();
      return passkeyProof(api, user, vouch, "share", { share }, [await sha256Hex(canonicalJson(share))]);
    },
  };
}

/** A signature over `payload` with this browser's device; rejects with HttpError "device-not-approved" when it has none. */
async function deviceSignature(payload: Record<string, unknown>): Promise<string> {
  const d = await stored();
  if (!d) throw new HttpError(403, "device-not-approved");
  const body = enc.encode(JSON.stringify({ ...payload, v: 1, exp: nowSeconds() + SIGNATURE_SECONDS, nonce: randomB64url(18) }));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, d.privateKey, body);
  return `${d.id}.${b64url(body)}.${b64url(sig)}`;
}

/** A click on a card an agent posted: the action chosen and the values sent with it. */
export type CardClick = { action: string; values: Record<string, unknown> };

/**
 * SHA-256 hex of a card click's values as canonical JSON (`canonicalJson`): the `card.values` a
 * card run signature names. The data plane derives the same text from the values claw-auth
 * forwards (its util::canonical_json), so the values must reach it as sent here.
 */
export async function cardValuesHash(values: Record<string, unknown>): Promise<string> {
  return sha256Hex(canonicalJson(values));
}

/**
 * What a person's browser approves when it starts a run: the conversation, the agent (`agent`: the
 * slug they see, or the agent's Spaces app id) and what starts it, one of:
 * the exact `task` text (the data plane's RunStart.task, byte for byte; the signature names its
 * SHA-256), the Spaces `message` it answers (by id, never its text: the data plane writes the run's
 * instruction from it), or a `click` on the card in that message. The reply goes to `transitKey`
 * (the `x-claw-transit-key` value). The data plane starts the run only for that agent, and every
 * later call in it reads the agent from the run's record (plane/devices.rs check_run_agent). A
 * Spaces message or card click names no agent: Spaces itself says which agent it delivered the
 * message to (its claw/events.ts mintRunAgentToken). With a `task`, what the user `attached` (the
 * items sent with it) is signed too: the data plane scopes the run's Spaces calls to it.
 *
 * A task this browser sealed (`sealTask`) is named instead by `sealedTask`, the box's `sealed`
 * text, and `intakeKey`, the intake public key it was sealed to, as claw-auth relayed it: the
 * signature names the SHA-256 of the box's bytes and that key, and no `task`. `command` is the
 * command sent in the open beside the box, signed so it can't be changed on the way.
 */
export type RunStart = { conversation: string; agent?: string | undefined; transitKey?: string | undefined } & (
  | { task: string; attached?: AttachedItem[] | undefined }
  | { sealedTask: string; intakeKey: string; command?: string | undefined; attached?: AttachedItem[] | undefined }
  | { message: string; command?: string | undefined; click?: CardClick | undefined }
);

/** An attached item as the run's request sends it; only `type`, `id` and `threadId` are signed. */
export type AttachedItem = { type: string; id: string; threadId?: string | undefined };

/** The kinds that scope a Spaces call (the data plane's plane/attached.rs KINDS). */
const SCOPING_KINDS = new Set(["channel", "ticket", "call"]);

/**
 * The signature's `attached` claim: SHA-256 hex of one `type\tid\tthreadId` line per channel,
 * ticket or call, trimmed of ASCII whitespace and each kind and id once, in order; an item with a
 * tab or line break in its id or thread is left out (plane/attached.rs `canonical`, `claim`).
 * None when nothing attached scopes a call.
 */
export async function attachedClaim(items: readonly AttachedItem[] | undefined): Promise<string | undefined> {
  const trim = (s: string) => s.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, "");
  const clean = (s: string) => !/[\t\n\r]/.test(s);
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const item of items ?? []) {
    if (typeof item.id !== "string" || !SCOPING_KINDS.has(item.type)) continue;
    const id = trim(item.id);
    const threadId = typeof item.threadId === "string" ? trim(item.threadId) : "";
    if (!id || !clean(id) || !clean(threadId) || seen.has(`${item.type}\t${id}`)) continue;
    seen.add(`${item.type}\t${id}`);
    lines.push(`${item.type}\t${id}\t${threadId}`);
  }
  return lines.length ? sha256Hex(lines.join("\n")) : undefined;
}

/** The device signature that approves `run` (op "run"). */
export async function runStartSignature(run: RunStart): Promise<string> {
  const attached = "message" in run ? undefined : await attachedClaim(run.attached);
  const what =
    "message" in run
      ? { message: run.message, ...(run.command ? { command: run.command } : {}), ...(run.click ? { card: { action: run.click.action, values: await cardValuesHash(run.click.values) } } : {}) }
      : {
          ...("sealedTask" in run ? { sealedTask: await sha256HexBytes(unb64url(run.sealedTask)), intakeKey: run.intakeKey, ...(run.command ? { command: run.command } : {}) } : { task: await sha256Hex(run.task) }),
          ...(attached ? { attached } : {}),
        };
  return deviceSignature({ op: "run", conversation: run.conversation, ...(run.agent ? { agent: run.agent } : {}), ...what, ...(run.transitKey ? { transitKey: run.transitKey } : {}) });
}

/** A run in `conversationId` for `agent` with `task` and what was `attached` to it (runStartSignature). */
export async function runSignature(conversationId: string, agent: string, task: string, transitKey?: string, attached?: readonly AttachedItem[]): Promise<string> {
  return runStartSignature({ conversation: conversationId, agent, task, transitKey, attached: attached ? [...attached] : undefined });
}

/**
 * A run in `conversationId` for `agent` whose task this browser sealed: `sealedTask` is the box's
 * `sealed` text (`sealTask`) and `intakeKey` the intake public key it was sealed to, as claw-auth
 * relayed it; `command` is the one sent beside the box (runStartSignature).
 */
export async function sealedRunSignature(conversationId: string, agent: string, sealedTask: string, intakeKey: string, transitKey?: string, attached?: readonly AttachedItem[], command?: string): Promise<string> {
  return runStartSignature({ conversation: conversationId, agent, sealedTask, intakeKey, command, transitKey, attached: attached ? [...attached] : undefined });
}

/**
 * The run answering the Spaces message `messageId` in `conversationId` (runStartSignature). Spaces
 * names the agent it went to; `agent` only when Spaces doesn't send it along (the "approve and run"
 * button on the agent's reply). `command` is the one the message is (task-command-names.ts
 * `messageCommand`): a control command is carried out instead of a run.
 */
export async function messageRunSignature(conversationId: string, messageId: string, agent?: string, command?: string): Promise<string> {
  return runStartSignature({ conversation: conversationId, message: messageId, command, agent });
}

/**
 * The run one card click starts: `click.action` on the card in message `messageId` (a write
 * approved and continued, questions answered, a plan approved, a proposed agent run, a /goal
 * started), with exactly `click.values` (runStartSignature). Spaces names the agent.
 */
export async function cardRunSignature(conversationId: string, messageId: string, click: CardClick, transitKey?: string): Promise<string> {
  return runStartSignature({ conversation: conversationId, message: messageId, click, transitKey });
}

/** The header that approves a run in `conversationId` for `agent` with `task` and what was `attached` (runSignature). */
export async function runSignatureHeaders(conversationId: string, agent: string, task: string, transitKey?: string, attached?: readonly AttachedItem[]): Promise<Record<string, string>> {
  return { "x-claw-device-signature": await runSignature(conversationId, agent, task, transitKey, attached) };
}

/** The header that approves a run in `conversationId` for `agent` with the task box `sealedTask` and what was `attached` (sealedRunSignature). */
export async function sealedRunSignatureHeaders(conversationId: string, agent: string, sealedTask: string, intakeKey: string, transitKey?: string, attached?: readonly AttachedItem[], command?: string): Promise<Record<string, string>> {
  return { "x-claw-device-signature": await sealedRunSignature(conversationId, agent, sealedTask, intakeKey, transitKey, attached, command) };
}

/**
 * SHA-256 of `text`, lowercase hex (WebCrypto, so it works in a page and a worker). Same digest as
 * xyne-claw-shared/mcp/canonical-json's `sha256Hex`.
 */
export async function sha256Hex(text: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
  return Array.from(h, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A signature that opens `refs` in `conversationId` for `transitKey`. */
export async function openSignature(conversationId: string, transitKey: string, refs: readonly string[]): Promise<string> {
  return deviceSignature({ op: "open", conversation: conversationId, transitKey, refs: await sha256Hex(refs.join("\n")) });
}

/** How long a scheduled job's or a connection's approval lasts: an hour under the data plane's 90 days, so a
 *  device clock a little fast is still within it. */
export const DELEGATION_SECONDS = 90 * 24 * 3600 - 3600;

/** `text` cut to at most `max` UTF-8 bytes, between characters. */
function withinBytes(text: string, max: number): string {
  let left = max;
  let out = "";
  for (const char of text) {
    left -= new TextEncoder().encode(char).length;
    if (left < 0) break;
    out += char;
  }
  return out;
}

/**
 * What the passkey approves for `job`: it may start runs of its agent without this browser, only
 * with this task and context (the data plane compares their SHA-256), for 90 days or until revoked,
 * and its agent may post in this workspace.
 */
async function jobDelegation(job: ScheduledJob): Promise<Record<string, unknown>> {
  return {
    agent: job.agentId,
    job: job.jobId,
    task: await sha256Hex(job.task),
    ...(job.context !== undefined ? { context: await sha256Hex(job.context) } : {}),
    ...(job.workspaceId ? { workspace: job.workspaceId } : {}),
    ...(job.label ? { label: withinBytes(job.label, 64) } : {}),
    until: nowSeconds() + DELEGATION_SECONDS,
  };
}

/** The same approval signed by this browser's device, from the job's card. It also ends when this browser is removed. */
export async function jobSignature(job: ScheduledJob): Promise<string> {
  return deviceSignature({ op: "delegate", ...(await jobDelegation(job)) });
}

/** SHA-256 hex of a write's canonical arguments (`canonicalJson`): the `args` a tool signature names. */
export async function argsHash(params: unknown): Promise<string> {
  return sha256Hex(canonicalJson(params ?? {}));
}

/** A write to approve: the tool call as the pending action names it, in `org`, the signer's. */
export type ToolCall = {
  org?: string | undefined;
  server: string;
  tool: string;
  params: unknown;
  conversation?: string | undefined;
  agent?: string | undefined;
  subagent?: string | undefined;
};

/**
 * A signature that approves one write: exactly this tool with these arguments (their canonical
 * SHA-256), in `org`, in `conversation`, for `agent` / `subagent` when the pending action names them. The
 * data plane runs it once; claw-auth can't change the call.
 */
export async function toolSignature(call: ToolCall): Promise<string> {
  return deviceSignature({
    op: "tool",
    ...forOrg(call.org),
    server: call.server,
    tool: call.tool,
    args: await argsHash(call.params),
    ...(call.conversation ? { conversation: call.conversation } : {}),
    ...(call.agent ? { agent: call.agent } : {}),
    ...(call.subagent ? { subagent: call.subagent } : {}),
  });
}

/** Whose connection: the user's own, an agent's or subagent's instance, or the org's. */
export type ConnectionOwner = "user" | "org" | `agent:${string}:${string}` | `subagent:${string}:${string}`;

/** A signature that lets the data plane open `server` (owned by `owner`) once to list its tools or check its health. */
export async function connectionSignature(c: { server: string; owner: ConnectionOwner; action: "list" | "health" }): Promise<string> {
  return deviceSignature({ op: "connection", server: c.server, owner: c.owner, action: c.action });
}

/** The header that carries a connection signature (`x-claw-device-signature`). */
export async function connectionSignatureHeaders(c: Parameters<typeof connectionSignature>[0]): Promise<Record<string, string>> {
  return { "x-claw-device-signature": await connectionSignature(c) };
}

// ── Model keys and connector credentials: never sent to claw-auth in plain text ─────────────────────────
// A key the person types is encrypted here to the data plane's intake key and the box signed by
// this device (op "credential"); claw-auth relays the box, the data plane opens and seals it
// (plane/credentials.rs obtain). Connecting an account signs its flow id the same way. Where a
// credential goes is worked out here from the screen (`credentialPlace`), and claw-auth's answer
// must name the same place. Copying a key to a shared row takes the passkey (deviceClient approveShare).

/** Where a typed key goes, as claw-auth's intake endpoint names it. */
export type CredentialIntake = { keyId: string; publicKey: string; org: string; user: string; agent?: string | undefined; path: string; kind: string };

/** Where the credential on screen is kept: its path and kind, which agent or subagent it is for, and who owns it when that isn't the person. */
export type CredentialPlace = { path: string; kind: string; agent?: string; owner?: "agent" | "subagent" | "org" };

/** A connector as the screen lists it. */
export type ConnectorRef = { id: string; type: string };

const keyKind = (provider: string, authType?: string | null) => (authType === "oauth_token" ? `${provider}-oauth` : provider);

/** The place of each credential a person can save (claw-auth's provider-credential-scope.ts and mcp-credential-vault.ts). */
export const credentialPlace = {
  userKey: (provider: string, authType?: string | null): CredentialPlace => ({ path: `creds/user/${provider}`, kind: keyKind(provider, authType) }),
  agentKey: (agentId: string, provider: string, authType?: string | null): CredentialPlace => ({ path: `creds/agent/${provider}`, kind: keyKind(provider, authType), agent: agentId, owner: "agent" }),
  userConnector: (server: ConnectorRef): CredentialPlace => ({ path: `creds/mcp/user/${server.id}`, kind: `mcp:${server.type}` }),
  agentConnector: (agentId: string, server: ConnectorRef, slug: string): CredentialPlace => ({ path: `creds/mcp/agent/${server.id}/${slug}`, kind: `mcp:${server.type}`, agent: agentId, owner: "agent" }),
  subagentConnector: (subagentId: string, server: ConnectorRef, slug: string): CredentialPlace => ({ path: `creds/mcp/subagent/${server.id}/${slug}`, kind: `mcp:${server.type}`, agent: subagentId, owner: "subagent" }),
  orgConnector: (server: ConnectorRef): CredentialPlace => ({ path: `creds/mcp/global/${server.id}`, kind: `mcp:${server.type}`, owner: "org" }),
};

/** claw-auth's answer names another credential than the one on screen; `message` is ready to show. */
export class CredentialPlaceError extends Error {
  constructor() {
    super("Claw's answer doesn't match the credential on this screen, so nothing was saved. Reload the page and try again.");
    this.name = "CredentialPlaceError";
  }
}

/** Rejects with CredentialPlaceError unless `named`, claw-auth's answer, is the credential on screen. */
export function checkPlace(named: { path: string; kind: string; agent?: string | undefined; user?: string | undefined }, place: CredentialPlace): void {
  const same = named.path === place.path && named.kind === place.kind && (named.agent || undefined) === place.agent;
  if (!same || (place.owner && named.user !== undefined && named.user !== place.owner)) throw new CredentialPlaceError();
}

/** The box the data plane opens: an ephemeral P-256 key and the key sealed for its owner, path and kind, which must be `place`'s. */
export async function sealTypedKey(intake: CredentialIntake, place: CredentialPlace, typed: { value: string; baseUrl?: string | undefined }): Promise<IntakeBox> {
  checkPlace(intake, place);
  return sealForIntake(intake, { value: typed.value, ...(typed.baseUrl ? { baseUrl: typed.baseUrl } : {}) });
}

/** The same box for a connector's typed fields (plane/connect.rs obtain): kind `mcp:<serverType>`. */
export async function sealConnectorFields(intake: CredentialIntake, place: CredentialPlace, fields: Record<string, string>): Promise<IntakeBox> {
  checkPlace(intake, place);
  return sealForIntake(intake, { fields });
}

export type IntakeBox = { keyId: string; epk: string; sealed: string };

async function sealForIntake(intake: CredentialIntake, body: Record<string, unknown>): Promise<IntakeBox> {
  const { epk, key } = await sealingKey(unb64url(intake.publicKey), INTAKE_INFO);
  const sealed = await aesSeal(key, intakeAad(intake), enc.encode(JSON.stringify(body)));
  return { keyId: intake.keyId, epk: b64url(epk), sealed: b64url(sealed) };
}

/** HKDF info, and the start of the AAD, for a typed key (src/plane/credentials.rs INTAKE_INFO). */
const INTAKE_INFO = "claw-credential/v1";

/** What a typed-key box is bound to: which intake key, owner, path and kind (credentials.rs intake_aad). */
export function intakeAad(intake: CredentialIntake): string {
  return `${INTAKE_INFO}|${intake.keyId}|${intake.org}|${intake.user}|${intake.agent ?? ""}|${intake.path}|${intake.kind}`;
}

// ── A chat turn's task: sealed here, opened only by the data plane ────────────
// The typed message is encrypted to the same intake key and the box named by the run's device
// signature (`RunStart.sealedTask`); claw-auth relays the box and keeps the reference the data
// plane answers (plane/api.rs runs/start `sealedTask`).

/** Whose run a task is sealed for, as claw-auth's task-intake endpoint names it, with the intake key. */
export type TaskIntake = { keyId: string; publicKey: string; org: string; user: string; agent?: string | undefined };

/** HKDF info, and the start of the AAD, for a task (src/plane/credentials.rs TASK_INFO). */
const TASK_INFO = "claw-task/v1";

/**
 * What a task box is bound to: which intake key, and the owner and conversation of the run it is
 * the task of. A compact JSON array (credentials.rs task_aad).
 */
export function taskAad(intake: TaskIntake, conversation: string): string {
  return JSON.stringify([TASK_INFO, intake.keyId, intake.org, intake.user, intake.agent ?? "", conversation]);
}

/**
 * The box the data plane opens as a run's task: an ephemeral P-256 key and `text` (UTF-8) sealed
 * for the run's owner in `conversation`. A blank `text` is refused here: there is no task to seal.
 */
export async function sealTask(intake: TaskIntake, conversation: string, text: string): Promise<{ keyId: string; epk: string; sealed: string }> {
  if (!text.trim()) throw new Error("a blank task is not sealed");
  const { epk, key } = await sealingKey(unb64url(intake.publicKey), TASK_INFO);
  const sealed = await aesSeal(key, taskAad(intake, conversation), enc.encode(text));
  return { keyId: intake.keyId, epk: b64url(epk), sealed: b64url(sealed) };
}

/** claw-auth's task-intake answer: the intake key and whose run, or `plainOnly` when the turn runs on the user's own device and is sent as text. */
const TaskIntakeReply = z.object({
  success: z.literal(true),
  data: z.union([
    z.object({ plainOnly: z.literal(true) }),
    z.object({ keyId: z.string().min(1), publicKey: z.string().min(1), org: z.string(), user: z.string(), agent: z.string().optional() }),
  ]),
});
const intakes = new Map<string, TaskIntake>();

/** claw-auth didn't say how to send this turn, so it isn't sent; `status` is its answer (0: none came). */
export class TaskIntakeError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Your message could not be encrypted, so it was not sent. Please try again.");
    this.status = status;
    this.name = "TaskIntakeError";
  }
}

/**
 * The intake key for a turn, or undefined when claw-auth says it goes as text. A key is kept in
 * memory until a turn fails (forgetTaskIntake); anything else is asked again, and no clear answer
 * rejects with a TaskIntakeError.
 */
async function taskIntake(url: string, fetchFn: typeof fetch): Promise<TaskIntake | undefined> {
  const hit = intakes.get(url);
  if (hit) return hit;
  const res = await fetchFn(url, { credentials: "include" }).catch(() => undefined);
  const reply = res?.status === 200 ? TaskIntakeReply.safeParse(await res.json().catch(() => undefined)).data : undefined;
  if (!reply) throw new TaskIntakeError(res?.status ?? 0);
  if ("plainOnly" in reply.data) return undefined;
  intakes.set(url, reply.data);
  return reply.data;
}

/** Ask for the intake key again on the next turn. Called when a turn fails: the key, or whose run it is for, may have changed. */
export function forgetTaskIntake(): void {
  intakes.clear();
}

/** Whether `s` is exactly one reference marker: the stored form of a sealed task. */
export function isSealedText(s: unknown): boolean {
  return typeof s === "string" && /^⟦ref:r_[0-9a-f]{24}⟧$/.test(s);
}

/**
 * The device signature for one chat turn, and the task box in place of the text, with the
 * message's `command` beside it: `command` when the caller names one (studio mode's `/design`),
 * else the one the text has (`chatCommand`). The box holds the whole message as typed. The text
 * is signed and sent as typed only when it is blank, or the turn runs on the user's own device: a local folder is attached, or
 * claw-auth says so (`plainOnly`; `localProvider` is the local model picked for this turn).
 * Otherwise a turn that can't be sealed rejects. With `intake` (the caller already has the key, as
 * an artifact app's run does) claw-auth isn't asked for one.
 */
export async function prepareChatTurn(input: {
  clawApiBase: string;
  slug: string;
  conversationId: string;
  text: string;
  transitKey?: string | undefined;
  attached?: readonly AttachedItem[] | undefined;
  localProvider?: string | undefined;
  command?: string | undefined;
  intake?: TaskIntake | undefined;
  fetch?: typeof fetch | undefined;
}): Promise<{ headers: Record<string, string>; sealedTask?: { keyId: string; epk: string; sealed: string }; command?: string }> {
  const { slug, conversationId, text, transitKey, attached, localProvider } = input;
  const plain = async () => ({ headers: await runSignatureHeaders(conversationId, slug, text, transitKey, attached) });
  // Without an approved device, signing rejects and nothing is sent.
  if (!text.trim() || attached?.some((item) => item.type === "local-folder") || !(await stored())) return plain();
  const query = new URLSearchParams({ conversation: conversationId, ...(localProvider ? { localProvider } : {}) });
  const intake = input.intake ?? await taskIntake(`${input.clawApiBase}/api/v1/agent-chat/${encodeURIComponent(slug)}/task-intake?${query}`, input.fetch ?? fetch);
  if (!intake) return plain();
  const sealedTask = await sealTask(intake, conversationId, text);
  const command = input.command ?? chatCommand(text);
  return { headers: await sealedRunSignatureHeaders(conversationId, slug, sealedTask.sealed, intake.publicKey, transitKey, attached, command), sealedTask, ...(command ? { command } : {}) };
}

/** SHA-256 hex of bytes. */
async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return Array.from(h, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * This device's signature saving one model key (op "credential"): the credential's path, kind and
 * agent, and `sealed` = SHA-256 hex of the box (a typed key) or the flow id (an account connection).
 */
export async function credentialSignature(c: { path: string; kind: string; agent?: string | undefined; box?: string; flow?: string }): Promise<string> {
  const sealed = c.box !== undefined ? await sha256HexBytes(unb64url(c.box)) : (c.flow ?? "");
  return deviceSignature({ op: "credential", path: c.path, kind: c.kind, ...(c.agent ? { agent: c.agent } : {}), sealed });
}

/** What a connector's credential is called in a box and a signature (data plane connect.rs `intake_kind`). */
const connectorKind = (serverType: string) => `mcp:${serverType}`;

/**
 * This device's signature starting the sign-in to `serverType`, the connector the person picked
 * (op "oauth-start"), for their own credential named by `intake` (the org, person and path a typed
 * connector's box is sealed for). An intake for another connector, or not a person's, is not signed.
 */
export async function oauthStartSignature(intake: CredentialIntake, serverType: string): Promise<string> {
  const kind = connectorKind(serverType);
  if (intake.kind !== kind || !intake.path.startsWith("creds/mcp/user/")) throw new Error("This sign-in is for another connector. Try again.");
  return deviceSignature({ op: "oauth-start", org: intake.org, user: intake.user, path: intake.path, kind });
}

/** This device's signature for forking `conversationId` into another of this user's conversations
 *  with the same agent (op "refs-copy"): the data plane copies its history only with it. */
export async function forkSignature(conversationId: string): Promise<string> {
  return deviceSignature({ op: "refs-copy", from: conversationId });
}

/** Copying one model key to a shared one, as the passkey approves it (the data plane's `share_hash`). */
export type KeyShare = { from: string; fromAgent?: string; to: string };
/** claw-auth's answer to a share that copies a key: the shared key it made, and what to approve. */
export type ShareStep = { needsApproval: true; sharedId: string; share: KeyShare };

// ── One small model task: sealed here, answered to this browser (plane/asks.rs) ──

/** The tasks the data plane has instructions for; what a person sends is only the task's fields. */
export type AskTask = "write-prompt" | "output-format" | "suggest-tools" | "check";

/** Who asks, as claw-auth's GET /ask/intake names them, with the intake key. */
export const AskIntake = z.object({ keyId: z.string().min(1), publicKey: z.string().min(1), org: z.string().min(1), user: z.string().min(1) });
export type AskIntake = z.infer<typeof AskIntake>;

/** HKDF info, and the start of the AAD, for an ask's input (src/plane/asks.rs). */
const ASK_INFO = "claw-ask/v1";

/** What an ask's box is bound to: which intake key, the task and who asks. A compact JSON array (asks.rs). */
export function askAad(intake: AskIntake, task: AskTask): string {
  return JSON.stringify([ASK_INFO, intake.keyId, task, intake.org, intake.user]);
}

/** The box /v1/ask opens, the task's fields as JSON, and the SHA-256 hex of its bytes, which names the ask. */
export async function sealAsk(intake: AskIntake, task: AskTask, input: Record<string, unknown>): Promise<{ box: IntakeBox; hash: string }> {
  const { epk, key } = await sealingKey(unb64url(intake.publicKey), ASK_INFO);
  const sealed = await aesSeal(key, askAad(intake, task), enc.encode(JSON.stringify(input)));
  return { box: { keyId: intake.keyId, epk: b64url(epk), sealed: b64url(sealed) }, hash: await sha256HexBytes(sealed) };
}

/**
 * Asking once (op "ask"): `input` is sealAsk's `hash`, `intakeKey` the intake public key it was
 * sealed to, as claw-auth relayed it (the data plane takes only its own), and `transitKey` the
 * `x-claw-transit-key` value the answer is sealed to.
 */
export async function askSignature(a: { task: AskTask; org: string; input: string; intakeKey: string; transitKey: string }): Promise<string> {
  return deviceSignature({ op: "ask", task: a.task, org: a.org, input: a.input, intakeKey: a.intakeKey, transitKey: a.transitKey });
}

// ── Agent texts: prompts, skills, instructions (plane/texts.rs) ───────────────
// Typed here, sealed to the data plane's intake key under its own HKDF info and AAD (so a text box
// never opens as a credential box), and the box signed by this device (op "text"); claw-auth relays it.

/** Where a text goes, as claw-auth's POST /texts/intake names it. */
export type TextIntake = {
  keyId: string;
  publicKey: string;
  org: string;
  owner: { user: string; agent?: string | undefined };
  kind: string;
  slot: string;
  base?: number | undefined;
  rowId?: string | undefined;
};

/** HKDF info, and the start of the AAD, for a text box (src/plane/texts.rs). */
const TEXT_INFO = "claw-text/v1";

/** What a text box is bound to: intake key, owner, kind, slot and the version it edits (texts.rs). */
export function textAad(intake: TextIntake): string {
  return `${TEXT_INFO}|${intake.keyId}|${intake.org}|${intake.owner.user}|${intake.owner.agent ?? ""}|${intake.kind}|${intake.slot}|${intake.base ?? ""}`;
}

/** The box texts/put opens: `{ text }` sealed for the intake's owner, kind, slot and base. */
export async function sealText(intake: TextIntake, text: string): Promise<{ keyId: string; epk: string; sealed: string }> {
  const { epk, key } = await sealingKey(unb64url(intake.publicKey), TEXT_INFO);
  const sealed = await aesSeal(key, textAad(intake), enc.encode(JSON.stringify({ text })));
  return { keyId: intake.keyId, epk: b64url(epk), sealed: b64url(sealed) };
}

/**
 * The slot of a text whose row the page knows (textTarget in claw-auth, texts.rs). A page that edits a
 * row it shows gives the slot itself, so the text goes to that row and no other.
 */
export const textSlot = {
  agentPrompt: (agentId: string) => `agents/${agentId}/prompt`,
  agentSetting: (agentId: string, key: string) => `agents/${agentId}/setting/${key}`,
  subagentPrompt: (id: string) => `subagent_definitions/${id}/prompt`,
  subagentSamples: (id: string) => `subagent_definitions/${id}/samples`,
  skillBody: (skillId: string) => `skills/${skillId}/body`,
  skillFile: async (skillId: string, path: string) => `skills/${skillId}/files/${(await sha256Hex(storedPath(path))).slice(0, 32)}`,
  sharedMemoryFile: (agentSlug: string, name: string) => `agent_memory_files/${agentSlug}/-/${name}`,
  project: (projectId: string) => `chat_projects/${projectId}`,
  loop: (commandId: string, part: "instruction" | "judge") => `loop_command_definitions/${commandId}/${part}`,
  scheduledJob: (jobId: string, part: "task" | "context" | "label") => `scheduled_jobs/${jobId}/${part}`,
  requestNote: (requestId: string) => `agent_requests/${requestId}/note`,
  connectorNote: (serverId: string) => `custom_connectors/${serverId}/note`,
  delegationReason: (callerAgentId: string, calleeAgentId: string) => `agent_delegation_grants/${callerAgentId}/${calleeAgentId}/reason`,
};

/** The longest text the data plane keeps, in UTF-16 units (its MAX_UNITS): by kind, or by an agent setting's key. */
const MAX_CHARS: Record<string, number> = {
  "delegation-reason": 1_000,
  "design-system": 32_000,
  "design-tokens": 64_000,
  designSystem: 32_000,
  "outputFormat.template": 16_384,
};

/** Refuse `text` for `kind` (an agent's setting: its `key`) before anything is sealed: too long, or words beside a marker this browser couldn't open. */
export function assertSealable(kind: string, text: unknown, key?: string): void {
  if (isTextMarker(text) || typeof text !== "string") return;
  if (hasAnyMarker(text)) throw new Error("This browser can't open one of these texts, so it can't change it. Approve this browser first, then reload the page.");
  const max = MAX_CHARS[key ?? kind];
  if (max && text.length > max) throw new Error(`This text is too long: ${text.length.toLocaleString("en-US")} characters, at most ${max.toLocaleString("en-US")}.`);
}

/** claw-auth's intake, once it is for the text asked for: `kind`, in `slot` when the browser knows it, aimed at `newRow` on a create. */
export function intakeFor(intake: TextIntake, kind: string, slot?: string, newRow?: NewTextRow): TextIntake {
  if (intake.kind !== kind || (slot && intake.slot !== slot)) throw new Error("Claw answered for another text. Reload the page and try again.");
  return newRow ? aimAtRow(intake, newRow) : intake;
}

/** The row a create call makes: its first text's intake (`create: true`) names the id the create sends. */
export type NewTextRow = { id?: string };

/**
 * A create's intake aimed at `row`. The first names its id; each later text of the same row gets
 * a fresh id from its intake, swapped here for the first's (an id is a whole slot and owner part),
 * so every text is sealed to the one row the create makes.
 */
export function aimAtRow(intake: TextIntake, row: NewTextRow): TextIntake {
  const fresh = intake.rowId;
  if (!fresh) throw new Error("texts/intake named no row id for a create");
  if (!row.id) {
    row.id = fresh;
    return intake;
  }
  const to = row.id;
  const aim = (s: string) => s.split(fresh).join(to);
  return { ...intake, rowId: to, slot: aim(intake.slot), owner: { ...intake.owner, ...(intake.owner.agent ? { agent: aim(intake.owner.agent) } : {}) } };
}

/** A payload's text fields: each one's kind and target, and its slot where the page knows the row. */
export type TextFields<P> = Partial<Record<keyof P, [kind: string, target: Record<string, unknown>, slot?: string | undefined]>>;

/** Kinds whose routes keep a field that sends back the marker the row holds; other routes keep a field left out. */
const MARKER_SENT_BACK = new Set(["agent-setting", "subagent-prompt", "subagent-samples", "skill-file", "loop-instruction", "loop-judge"]);

/**
 * `payload` with each named text field sealed by `seal` for its kind and target, one at a time (a
 * create's first names its row). A `⟦text⟧` marker this browser couldn't open is never sealed as
 * the text: it goes back as it came or is left out, so the row keeps its text.
 */
export async function withSealedTexts<P extends object>(
  payload: P,
  fields: TextFields<P>,
  seal: (kind: string, target: Record<string, unknown>, text: string, slot: string | undefined) => Promise<unknown>,
): Promise<P> {
  const out = { ...payload } as Record<string, unknown>;
  const named = Object.entries(fields) as Array<[string, [string, Record<string, unknown>, (string | undefined)?]]>;
  for (const [field, [kind, target]] of named) assertSealable(kind, out[field], target["settingKey"] as string | undefined);
  for (const [field, [kind, target, slot]] of named) {
    const text = out[field];
    if (isTextMarker(text)) {
      if (!MARKER_SENT_BACK.has(kind)) delete out[field];
    } else if (typeof text === "string" && text) out[field] = await seal(kind, target, text, slot);
  }
  return out as unknown as P;
}

/** claw-auth's /users/me, for the org this session acts in. */
const Me = z.object({ orgId: z.string().min(1).optional() });
const orgs = new Map<string, Promise<string | undefined>>();

/**
 * The org this browser's session acts in, which every text signature names, from claw-auth at
 * `baseUrl` (`…/api/v1`), in the workspace `headers` name if any. Kept until forgetClawOrg; undefined when claw-auth doesn't say.
 */
export function clawOrg(baseUrl: string, headers: Record<string, string> = {}): Promise<string | undefined> {
  const key = `${baseUrl} ${headers["x-workspace-id"] ?? ""}`;
  const known = orgs.get(key) ?? fetchData(`${baseUrl}/users/me`, Me, undefined, headers).then((me) => me.orgId);
  orgs.set(key, known);
  known.catch(() => orgs.delete(key));
  return known;
}

/** Ask for the org again (the data plane said a signature named another one). */
export const forgetClawOrg = (): void => orgs.clear();

const forOrg = (org: string | undefined) => (org ? { org } : {});

/** Saving one text (op "text"): `box` is sealText's `sealed`; the signature names its SHA-256 hex. */
export async function textSignature(t: { org: string | undefined; kind: string; slot: string; box: string; base?: number | undefined; activate: boolean }): Promise<string> {
  const sealed = await sha256HexBytes(unb64url(t.box));
  return deviceSignature({ op: "text", ...forOrg(t.org), kind: t.kind, slot: t.slot, sealed, ...(t.base !== undefined ? { base: t.base } : {}), activate: t.activate });
}

/** Opening `ids` (`t_…` or `t_…@n`, in request order) for `transitKey` (the `x-claw-transit-key` value). */
export async function textOpenSignature(org: string | undefined, transitKey: string, ids: readonly string[]): Promise<string> {
  return deviceSignature({ op: "text-open", ...forOrg(org), transitKey, texts: await sha256Hex(ids.join("\n")) });
}

/** Making a saved or proposed version of `text` active (a rollback, an approved proposal), or rejecting a proposal. */
export async function textActivateSignature(org: string | undefined, text: { id: string; kind: string; slot: string }, version: number, action: "activate" | "reject"): Promise<string> {
  return deviceSignature({ op: "text-activate", ...forOrg(org), id: text.id, kind: text.kind, slot: text.slot, version, action });
}

/** Copying text `from` (`t_…` or `t_…@n`) into the text of slot `toSlot`. */
export async function textCopySignature(org: string | undefined, from: string, toSlot: string): Promise<string> {
  return deviceSignature({ op: "text-copy", ...forOrg(org), from, toSlot });
}

/** A skill file's path as claw-auth stores it (normalizeSkillRelativePath). */
const storedPath = (path: string) => path.trim().replace(/\\/g, "/").split("/").filter((s) => s && s !== ".").join("/");

/** A stored text as its editor sees it: what it is, and the active version when they know it. */
export type NamedText = { id: string; kind: string; slot: string; version?: number };
/** The texts a save deletes, with its editor's signature over exactly these. */
export type SignedTextDelete = { texts: NamedText[]; deviceSignature: string };

/** The texts of the files of skill `skillId`, as the list `current` names them, that an upload of `files` removes. */
export async function removedFileTexts(
  skillId: string,
  current: ReadonlyArray<{ relativePath: string; textId?: string | undefined; skillId?: string | undefined }>,
  files: ReadonlyArray<{ relativePath: string }>,
): Promise<NamedText[]> {
  const kept = new Set(files.map((f) => storedPath(f.relativePath)));
  const out: NamedText[] = [];
  for (const { relativePath, textId, skillId: of } of current) {
    if (!textId) continue;
    if (of !== skillId) throw new Error("Claw answered for another skill's files. Reload the page and try again.");
    if (!kept.has(storedPath(relativePath))) out.push({ id: textId, kind: "skill-file", slot: await textSlot.skillFile(skillId, relativePath) });
  }
  return out;
}

/** Deleting `texts` with every version: only as the kind, slot and version named here (texts.rs, Doomed). */
export async function signedTextDelete(org: string | undefined, texts: NamedText[]): Promise<SignedTextDelete> {
  const lines = texts.map((t) => `${t.id}|${t.kind}|${t.slot}|${t.version ?? ""}`).sort();
  return { texts, deviceSignature: await deviceSignature({ op: "text-delete", ...forOrg(org), texts: await sha256Hex(lines.join("\n")) }) };
}

/** Approving anchored edits on version `base` of text `id`: the signature names the edits' canonical SHA-256. */
export async function textEditSignature(org: string | undefined, id: string, base: number, edits: ReadonlyArray<{ oldText: string; newText: string }>): Promise<string> {
  return deviceSignature({ op: "text-edit", ...forOrg(org), id, base, edits: await sha256Hex(canonicalJson(edits)) });
}

// ── Stored files (plane/file_store.rs) ────────────────────────────────────────

/** Opening file `id` for `transitKey` (the `x-claw-transit-key` value). */
export async function fileOpenSignature(id: string, transitKey: string): Promise<string> {
  return deviceSignature({ op: "file-open", file: id, transitKey });
}

/** Letting others in `org` open one's own file: only those in `workspace`, only until `until` (unix seconds), when given. */
export type FileShare = { org: string | undefined; file: string; workspace?: string | undefined; until?: number | undefined };
export async function fileShareSignature(s: FileShare): Promise<string> {
  return deviceSignature({ op: "file-share", ...forOrg(s.org), file: s.file, ...(s.workspace ? { workspace: s.workspace } : {}), ...(s.until !== undefined ? { until: s.until } : {}) });
}

/** Deleting one's own file, or all of one's own in a conversation or app. */
export async function fileDeleteSignature(what: { file: string } | { conversation: string } | { app: string }): Promise<string> {
  return deviceSignature({ op: "file-delete", ...what });
}

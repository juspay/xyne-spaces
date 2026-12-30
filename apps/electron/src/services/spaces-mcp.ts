/**
 * Spaces MCP sign-in from the desktop app.
 *
 * The Spaces MCP (`@xyne/spaces-mcp` 0.4+) keeps its sign-in, the session and its transit
 * key, in the operating system's credential store through `@xyne/spaces-sdk`: the macOS
 * Keychain, Windows DPAPI, or the Linux Secret Service or kernel keyring, under the
 * credential scope `mcp`. Nothing is kept in a plaintext file. These run in the main
 * process on the page's behalf, through the same SDK and the same store, so a sign-in here
 * is the one every MCP server on this computer uses:
 *
 * - `signInSpacesMcp` runs the SDK's own sign-in (`credentials.login`, as `spaces_login`
 *   does), but approves it with the app's own login (the button press is the consent).
 *   The SDK saves the session and a new transit key to the store. Running MCP servers
 *   pick it up on their next call. The new key is then verified.
 * - `verifySpacesMcpKey` verifies the saved sign-in's transit key. Where Spaces requires it,
 *   it emails the user a 6-digit code: the status then carries what the page shows to ask for
 *   it (`code`), `submitSpacesMcpCode` takes the code, and `resendSpacesMcpCode` has a new one
 *   sent. A code that is never entered leaves the sign-in saved, to verify later.
 * - `getSpacesMcpStatus` reads the store and asks Spaces who the session is
 *   (`users.me`, over API v3 with transit encryption). It never has a code sent.
 * - `signOutSpacesMcp` ends the sign-in on Spaces and removes it from the store; when Spaces
 *   cannot be told, it is removed from the store anyway and the result says so.
 * - Once the sign-in works, this computer is approved for Xyne Claw (`approveSpacesMcpClaw`,
 *   also started by sign-in): Claw's tools need a device key that a person approves in a
 *   browser with their passkey. The SDK makes the key and saves it with the sign-in, and this
 *   opens Spaces' approval page in the default browser; the status carries the code to enter
 *   there until it is approved. The page can also stop waiting (`cancelSpacesMcpClaw`).
 *
 * `~/.xyne/agent/spaces.json` keeps only settings: a sign-in here saves this deployment's
 * address there (`baseUrl`, for MCP clients that set none). A session an earlier desktop build
 * or MCP left there is never used, as the MCP itself never uses one: anything that can write
 * the file could choose the account the MCP acts as. It is ended on its deployment (best
 * effort) and removed from the file.
 *
 * The page passes in only the emailed code — no path, no address, no token — and gets back
 * only an outcome, never the session: the address is worked out here, so a page cannot have
 * a session sent somewhere else, and the token stays in this process.
 */

import { net, shell } from 'electron';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  AuthError,
  createClient,
  SdkError,
  type ClawDeviceApprovalPrompt,
  type SpacesClient,
  type TransitKeyCodePrompt,
  type TransitKeyCodeRequest,
} from '@xyne/spaces-sdk';
import { config } from '../app/config';
import { getMainWindow } from '../window/manager';
import { errorLogger } from './logger/Logger';

/** The MCP's credential scope: its sign-in, apart from the CLI's and other tools' to the same Spaces. */
const CREDENTIAL_SCOPE = 'mcp';

/** A session as Xyne SSO issues it. */
interface SsoSession {
  cookie: { name: string; value: string };
  expiresAt: number;
  userId: string;
  workspaceId: string;
  /** Issued when the sign-in asked for renewal, as this one does. */
  refreshToken?: string;
  refreshExpiresAt?: number;
}

/** The emailed code a key verification is waiting for, as the page shows it. */
export interface SpacesMcpCodeRequest {
  /** Where the code was sent, masked (`p***@example.com`). */
  maskedEmail: string;
  /** When the code stops working, in epoch milliseconds. */
  expiresAt: number;
  /** Tries left, once a wrong code was entered. */
  attemptsLeft?: number;
  /** Whether the code entered last was wrong. */
  wrongCode: boolean;
}

/** Whether this computer is approved for Xyne Claw, as far as this run of the app knows. */
export type SpacesMcpClaw =
  | { state: 'approved' }
  /** Waiting for the user to approve it on `link`, in a browser, by entering `code`. */
  | { state: 'pending'; link: string; code: string; expiresAt: number };

export type SpacesMcpStatus =
  | {
      state: 'signed_in';
      user?: { name: string; email: string };
      until: number;
      renewsAutomatically: boolean;
      /** Where the sign-in is kept, e.g. "macOS Keychain". */
      storedIn?: string;
      /** Absent when not known: not asked yet in this run of the app, or the user chose not now. */
      claw?: SpacesMcpClaw;
    }
  /** Signed in, but the sign-in's transit key is not verified, so the MCP cannot use it yet. */
  | {
      state: 'unverified';
      /** Set while Spaces waits for the code it emailed. */
      code?: SpacesMcpCodeRequest;
      storedIn?: string;
    }
  | { state: 'signed_out' }
  /** Spaces no longer accepts the saved session: signed out elsewhere, or the user was removed */
  | { state: 'invalid' }
  | { state: 'unreachable'; message: string };

export type SpacesMcpSignInResult =
  | { ok: true; status: SpacesMcpStatus }
  /** With `status` when the sign-in is saved but its key could not be verified. */
  | { ok: false; message: string; status?: SpacesMcpStatus };

export type SpacesMcpSignOutResult =
  | { ok: true; status: SpacesMcpStatus; notice?: string }
  | { ok: false; message: string };

const REQUEST_TIMEOUT_MS = 15_000;

/** Sent when deciding a sign-in request: Spaces refuses a decision without it. */
const SSO_CONSENT_HEADERS = { 'x-sdk-sso-consent': '1' };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Longest a sign-in waits for Spaces to end the sign-in it replaces. */
const SIGN_OUT_WAIT_MS = 5_000;

/** How often the sign-in asks Spaces whether the request was approved, and for how long. */
const POLL_INTERVAL_MS = 1_000;
const LOGIN_TIMEOUT_MS = 60_000;

/** Longest a sign-in waits for the Claw approval page to be ready before answering. */
const CLAW_ASK_WAIT_MS = 10_000;

/** How long a code is waited for past its own expiry, for a computer whose clock is off. */
const CODE_EXPIRY_GRACE_MS = 60_000;

/** Store names as people know them. */
const STORE_NAMES: Record<string, string> = {
  'macos-keychain': 'the macOS Keychain',
  'windows-dpapi': 'Windows DPAPI',
  'secret-service': 'the system keyring',
  'kernel-keyring': 'the kernel keyring',
  memory: 'memory only',
};

/** `~/.xyne/agent/spaces.json`, or under `XYNE_AGENT_DIR`, as the MCP resolves it. */
function configPath(): string {
  const envDir = process.env.XYNE_AGENT_DIR;
  if (envDir) {
    if (envDir === '~') return path.join(os.homedir(), 'spaces.json');
    if (envDir.startsWith('~/')) return path.join(os.homedir(), envDir.slice(2), 'spaces.json');
    return path.join(envDir, 'spaces.json');
  }
  return path.join(os.homedir(), '.xyne', 'agent', 'spaces.json');
}

/**
 * The address the MCP should use for this deployment: the backend's public
 * host, without the app's `app.` prefix, as the Developers tab shows it. Not
 * the mTLS host, which the MCP cannot reach.
 */
export function spacesMcpBaseUrl(): string {
  const url = new URL(config.BACKEND_URL);
  url.hostname = url.hostname.replace(/^app\./, '');
  return url.origin;
}

/** Where the app's own API calls go, so its login cookies apply. */
function appApiOrigin(): string {
  const page = getMainWindow()?.webContents.getURL();
  try {
    if (page && new URL(page).origin === new URL(config.MTLS_FRONTEND_URL).origin) {
      return new URL(config.MTLS_BACKEND_URL).origin;
    }
  } catch {
    // Not a URL (e.g. before the page loads): use the ordinary backend
  }
  return new URL(config.BACKEND_URL).origin;
}

/**
 * A client for the MCP's sign-in to `baseUrl`, in the OS credential store. Given a
 * session, the client saves it to the store (replacing what was there) on its first look.
 */
function mcpClient(baseUrl: string, session?: SsoSession, onClawDeviceApproval?: ClawDeviceApprovalPrompt): SpacesClient {
  return createClient({
    baseUrl,
    credentialStore: 'auto',
    credentialScope: CREDENTIAL_SCOPE,
    timeout: REQUEST_TIMEOUT_MS,
    ...(session ? { session } : {}),
    ...(onClawDeviceApproval ? { onClawDeviceApproval } : {}),
  });
}

interface HttpResult {
  status: number;
  body: unknown;
}

/**
 * One JSON request through Electron's network stack, for the sign-in steps. `withAppLogin`
 * sends the app's own cookies, which is how the app approves the sign-in.
 */
function request(
  method: 'GET' | 'POST',
  url: string,
  options: { body?: unknown; withAppLogin?: boolean; headers?: Record<string, string> } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = net.request({ method, url, useSessionCookies: options.withAppLogin === true });
    req.setHeader('Accept', 'application/json');
    if (options.body !== undefined) req.setHeader('Content-Type', 'application/json');
    for (const [name, value] of Object.entries(options.headers ?? {})) req.setHeader(name, value);

    const timer = setTimeout(() => {
      req.abort();
      reject(new Error('Spaces did not respond in time'));
    }, REQUEST_TIMEOUT_MS);

    req.on('response', (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        clearTimeout(timer);
        const text = Buffer.concat(chunks).toString('utf-8');
        let body: unknown = undefined;
        try {
          body = text ? JSON.parse(text) : undefined;
        } catch {
          body = text;
        }
        resolve({ status: response.statusCode, body });
      });
      response.on('error', (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    req.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });

    if (options.body !== undefined) req.write(JSON.stringify(options.body));
    req.end();
  });
}

function field(body: unknown, key: string): unknown {
  return body && typeof body === 'object' ? (body as Record<string, unknown>)[key] : undefined;
}

function messageOf(body: unknown, fallback: string): string {
  const message = field(body, 'message');
  return typeof message === 'string' && message ? message : fallback;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isSsoSession(value: unknown): value is SsoSession {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<SsoSession>;
  return (
    typeof v.cookie?.name === 'string' &&
    typeof v.cookie.value === 'string' &&
    typeof v.expiresAt === 'number' &&
    typeof v.userId === 'string' &&
    typeof v.workspaceId === 'string'
  );
}

/** End a sign-in on Spaces by its refresh token. Bounded and best effort. */
async function endSignIn(baseUrl: string, refreshToken: string): Promise<void> {
  const ended = request('POST', `${baseUrl}/api/sdk/auth/sso/logout`, { body: { refreshToken } }).catch(
    () => undefined,
  );
  await Promise.race([ended, sleep(SIGN_OUT_WAIT_MS)]);
}

async function readStoredConfig(): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(configPath(), 'utf-8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined; // no file, or not JSON
  }
}

/** Replace `spaces.json` in one step (temporary file, then rename), owner-only, as the MCP writes it. */
async function writeStoredConfig(stored: Record<string, unknown>): Promise<void> {
  const file = configPath();
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
  await fs.chmod(temporary, 0o600);
  await fs.rename(temporary, file);
}

/**
 * Save this deployment's address as `baseUrl` in `spaces.json`, keeping the rest. Not a
 * secret: it is how an MCP client with no `XYNE_SPACES_BASE_URL` of its own (this repo's
 * `.mcp.json`) knows which Spaces the sign-in is for.
 */
async function saveBaseUrl(baseUrl: string): Promise<void> {
  const stored = (await readStoredConfig()) ?? {};
  if (stored.baseUrl === baseUrl) return;
  await writeStoredConfig({ ...stored, baseUrl });
}

/**
 * End and remove a session left as plaintext in `spaces.json` (by an earlier desktop build or
 * MCP). It is never moved into the credential store: anything that can write the file could
 * otherwise choose the account the MCP acts as. It is ended on the deployment the file names
 * (best effort, `https` or this machine only), and removed from the file whether or not that
 * worked: a copy left there is the risk.
 */
async function discardLegacySession(): Promise<void> {
  const stored = await readStoredConfig();
  if (!stored) return;
  const { session, ...rest } = stored;
  if (!isSsoSession(session)) return;

  try {
    const named = typeof rest.baseUrl === 'string' ? withoutTrailingSlashes(rest.baseUrl.trim()) : '';
    const baseUrl = isSecureUrl(named) ? named : spacesMcpBaseUrl();
    if (session.refreshToken) await endSignIn(baseUrl, session.refreshToken);
  } finally {
    await writeStoredConfig(rest);
  }
}

/** `url` without its trailing slashes. A loop, not a regex: linear however many slashes it holds. */
function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47 /* "/" */) end--;
  return url.slice(0, end);
}

/** Whether `url` may carry a session: `https`, or plain `http` to this machine. */
function isSecureUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:') return true;
  const host = parsed.hostname.toLowerCase();
  return parsed.protocol === 'http:' && (host === 'localhost' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host));
}

/**
 * Approve a sign-in request with the app's own login. Resolves with why it could not be
 * approved, or undefined once it is. A request it could not approve is denied, when the
 * app's login allows that, so the sign-in waiting on it ends at once instead of timing out.
 */
async function approveWithAppLogin(userCode: string): Promise<string | undefined> {
  const url = `${appApiOrigin()}/api/sdk/auth/sso/approve`;
  const decide = (approved: boolean): Promise<HttpResult> =>
    request('POST', url, { body: { userCode, approved }, withAppLogin: true, headers: SSO_CONSENT_HEADERS });
  try {
    const approve = await decide(true);
    if (approve.status === 200) return undefined;
    if (approve.status !== 401) {
      await decide(false).catch(() => undefined);
    }
    return approve.status === 401
      ? 'The app is not signed in to Spaces. Sign in to the app, then try again.'
      : messageOf(approve.body, 'Spaces did not approve the sign-in.');
  } catch (error) {
    return `Could not approve the sign-in: ${errorText(error)}`;
  }
}

/** Approving this computer for Claw, while the SDK waits for it (up to 15 minutes). */
interface ClawApproval {
  link?: string;
  code?: string;
  expiresAt?: number;
  /** Settles once the approval page is open, or the approval ended without needing one. */
  asked: Promise<void>;
}

let clawApproval: ClawApproval | undefined;
/** Whether the current sign-in's device was approved, as found in this run of the app. */
let clawApproved = false;

/** An approval page Spaces named: opened only when it is Spaces' `/approve-device` over http(s). */
function isApprovalPage(link: string): boolean {
  try {
    const url = new URL(link);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.pathname === '/approve-device';
  } catch {
    return false;
  }
}

function clawStatus(): SpacesMcpClaw | undefined {
  const pending = clawApproval;
  if (pending?.link && pending.code && pending.expiresAt) {
    return { state: 'pending', link: pending.link, code: pending.code, expiresAt: pending.expiresAt };
  }
  return clawApproved ? { state: 'approved' } : undefined;
}

/**
 * Have this computer approved for Claw, or join the approval in progress. Resolves once the
 * approval page is open in the browser, or at once when the saved device is still approved.
 * The SDK then waits for the approval in the background and keeps it with the sign-in.
 */
function startClawApproval(baseUrl: string): Promise<void> {
  if (clawApproval) return clawApproval.asked;
  let told!: () => void;
  const current: ClawApproval = {
    asked: new Promise<void>((resolve) => {
      told = resolve;
    }),
  };
  const onClawDeviceApproval: ClawDeviceApprovalPrompt = ({ link, code, expiresAt }) => {
    if (clawApproval !== current) throw new Error('The Claw approval was stopped.');
    if (!isApprovalPage(link)) throw new Error('Spaces named an unexpected approval page.');
    Object.assign(current, { link, code, expiresAt });
    void shell.openExternal(link);
    told();
  };
  clawApproval = current;
  void mcpClient(baseUrl, undefined, onClawDeviceApproval)
    .credentials.approveClawDevice()
    .then(() => {
      clawApproved = true;
    })
    .catch((error: unknown) => {
      errorLogger.warn('[spaces-mcp] Claw approval ended', { error: errorText(error) });
    })
    .finally(() => {
      if (clawApproval === current) clawApproval = undefined;
      told();
    });
  return current.asked;
}

/** Forget the Claw approval of a sign-in that is being replaced or removed. */
function forgetClaw(): void {
  clawApproval = undefined;
  clawApproved = false;
}

/** For a step that left the sign-in working: start approving Claw too, and answer once its page is open. */
async function withClaw(result: SpacesMcpSignInResult): Promise<SpacesMcpSignInResult> {
  if (!result.ok || result.status.state !== 'signed_in' || clawApproved) return result;
  await Promise.race([startClawApproval(spacesMcpBaseUrl()), sleep(CLAW_ASK_WAIT_MS)]);
  return { ok: true, status: await getSpacesMcpStatus() };
}

/** Approve this computer for Claw: opens Spaces' approval page when it needs approving. */
export async function approveSpacesMcpClaw(): Promise<SpacesMcpSignInResult> {
  const status = await getSpacesMcpStatus();
  if (status.state !== 'signed_in') {
    return { ok: false, message: 'Sign the MCP in first, then allow Claw.', status };
  }
  return withClaw({ ok: true, status });
}

/** Stop waiting for the Claw approval (the user chose not now). An approval given later still counts. */
export async function cancelSpacesMcpClaw(): Promise<SpacesMcpStatus> {
  clawApproval = undefined;
  return getSpacesMcpStatus();
}

/** A code Spaces emailed, waiting for the page to pass it in. */
interface PendingCode {
  request: TransitKeyCodeRequest;
  expiresAt: number;
  attemptsLeft?: number;
  wrongCode: boolean;
  resolve: (code: string) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/** One verification of the saved sign-in's key, from its start until it is verified or fails. */
interface Verification {
  code?: PendingCode;
  cancelled: boolean;
  /** Told when Spaces asks for a code, then forgotten: the calls waiting for the next step. */
  waiting: (() => void)[];
  /** Settles when the key is verified, or with why it was not. */
  ended: Promise<void>;
}

/** The verification in progress, if any: there is one sign-in, so at most one. */
let verification: Verification | undefined;

/** Give up on the code once it has expired with none entered; the page can start again. */
function armExpiry(code: PendingCode): void {
  if (code.timer) clearTimeout(code.timer);
  code.timer = setTimeout(
    () => code.reject(new Error('The code expired before it was entered.')),
    Math.max(0, code.expiresAt - Date.now()) + CODE_EXPIRY_GRACE_MS,
  );
}

/** Verify the key of the sign-in `client` is for. Nothing is sent when it is already registered. */
function startVerification(client: SpacesClient): Verification {
  const current: Verification = { cancelled: false, waiting: [], ended: Promise.resolve() };
  const onVerificationCode: TransitKeyCodePrompt = (request) =>
    new Promise<string>((resolve, reject) => {
      if (current.cancelled) {
        reject(new Error('The verification was cancelled.'));
        return;
      }
      const take = <T>(settle: (value: T) => void) => (value: T): void => {
        if (code.timer) clearTimeout(code.timer);
        if (current.code === code) current.code = undefined;
        settle(value);
      };
      const code: PendingCode = {
        request,
        expiresAt: request.expiresAt,
        attemptsLeft: request.attemptsLeft,
        wrongCode: request.wrongCode,
        resolve: take(resolve),
        reject: take(reject),
      };
      current.code = code;
      armExpiry(code);
      for (const told of current.waiting.splice(0)) told();
    });
  current.ended = client.credentials.verifyKey({ onVerificationCode }).finally(() => {
    if (verification === current) verification = undefined;
  });
  current.ended.catch(() => undefined); // reported by the call waiting on it, if any
  verification = current;
  return current;
}

/** Drop the verification in progress: its sign-in is being replaced or removed. */
function cancelVerification(): void {
  const current = verification;
  if (!current) return;
  verification = undefined;
  current.cancelled = true;
  current.code?.reject(new Error('The verification was cancelled.'));
}

/** Resolves once `current` is verified or asks for a code; rejects if it fails. Call it before passing a code in. */
function nextStep(current: Verification): Promise<void> {
  const asked = new Promise<void>((resolve) => {
    current.waiting.push(resolve);
  });
  return Promise.race([current.ended, asked]);
}

/** Why a key could not be verified, for someone who can press Verify again. */
function verificationErrorText(error: unknown): string {
  const reason = error instanceof SdkError ? error.reason : undefined;
  if (reason === 'TRANSIT_KEY_CHALLENGE_EXPIRED') return 'The code expired. Verify again to get a new one.';
  if (reason === 'TRANSIT_KEY_CHALLENGE_LOCKED') return 'Too many wrong codes. Verify again to get a new one.';
  return errorText(error);
}

/** The outcome of a step: the status, which carries the code to enter when there is one. */
async function outcomeOf(step: Promise<void>): Promise<SpacesMcpSignInResult> {
  try {
    await step;
    return { ok: true, status: await getSpacesMcpStatus() };
  } catch (error) {
    errorLogger.warn('[spaces-mcp] Key verification failed', { error: errorText(error) });
    return { ok: false, message: verificationErrorText(error), status: await getSpacesMcpStatus() };
  }
}

const NO_CODE = 'There is no code to enter any more. Verify again to get a new one.';

/** Verify the saved sign-in's key, or join the verification in progress. */
export async function verifySpacesMcpKey(): Promise<SpacesMcpSignInResult> {
  if (verification?.code) return { ok: true, status: await getSpacesMcpStatus() };
  return withClaw(await outcomeOf(nextStep(verification ?? startVerification(mcpClient(spacesMcpBaseUrl())))));
}

/** Pass in the code the user received. A wrong one comes back as a status asking again. */
export async function submitSpacesMcpCode(code: string): Promise<SpacesMcpSignInResult> {
  const current = verification;
  if (!current?.code) return { ok: false, message: NO_CODE, status: await getSpacesMcpStatus() };
  const step = nextStep(current);
  current.code.resolve(code);
  return withClaw(await outcomeOf(step));
}

/** Have a new code emailed; the previous one stops working. */
export async function resendSpacesMcpCode(): Promise<SpacesMcpSignInResult> {
  const code = verification?.code;
  if (!code) return { ok: false, message: NO_CODE, status: await getSpacesMcpStatus() };
  try {
    code.expiresAt = (await code.request.resend()).expiresAt;
    code.attemptsLeft = undefined;
    code.wrongCode = false;
    if (verification?.code === code) armExpiry(code);
    return { ok: true, status: await getSpacesMcpStatus() };
  } catch (error) {
    return { ok: false, message: verificationErrorText(error), status: await getSpacesMcpStatus() };
  }
}

/**
 * Sign the Spaces MCP in as the user signed in to the app, with the SDK's own sign-in
 * (`credentials.login`: Xyne SSO, then the session and a new transit key saved to the
 * credential store), approving the request with the app's login: the button press is the
 * consent. The sign-in it replaces is ended on Spaces, and the new key is verified last, so
 * a code that is not entered does not undo the sign-in.
 */
export async function signInSpacesMcp(): Promise<SpacesMcpSignInResult> {
  cancelVerification();
  // A new sign-in has no device key yet: Claw is approved for it afresh.
  forgetClaw();
  const baseUrl = spacesMcpBaseUrl();
  const client = mcpClient(baseUrl);
  let replaced: string | undefined;
  try {
    await discardLegacySession();
    if (await client.credentials.isSignedIn()) replaced = client.getSession()?.refreshToken;
  } catch (error) {
    return { ok: false, message: `This computer's credential store could not be used: ${errorText(error)}` };
  }

  let approval: Promise<string | undefined> = Promise.resolve(undefined);
  try {
    const session = await client.credentials.login({
      pollIntervalMs: POLL_INTERVAL_MS,
      timeoutMs: LOGIN_TIMEOUT_MS,
      // Called with the request's code as soon as Spaces issues it; the SDK polls meanwhile.
      onUserCode: (userCode) => {
        approval = approveWithAppLogin(userCode);
      },
    });
    if (replaced && replaced !== session.refreshToken) await endSignIn(baseUrl, replaced);
    await saveBaseUrl(baseUrl).catch((error: unknown) =>
      errorLogger.warn('[spaces-mcp] Could not save the address', { error: errorText(error) }),
    );
  } catch (error) {
    // A failed approval explains the failure better than the poll that followed it.
    const refused = await approval;
    errorLogger.warn('[spaces-mcp] Sign-in failed', { error: refused ?? errorText(error) });
    return { ok: false, message: refused ?? `Could not sign in to Spaces at ${baseUrl}: ${errorText(error)}` };
  }
  return withClaw(await outcomeOf(nextStep(startVerification(client))));
}

/**
 * Whether the MCP's saved sign-in works for this deployment. A sign-in whose key is not
 * verified is not asked about: any request with it would have a code emailed. Asking Spaces may renew the
 * session first when it is about to expire; the SDK does that under the store's lock, so
 * a running MCP server sharing the sign-in picks the renewal up rather than renewing twice.
 */
export async function getSpacesMcpStatus(): Promise<SpacesMcpStatus> {
  const baseUrl = spacesMcpBaseUrl();
  const client = mcpClient(baseUrl);
  let storedIn: string | undefined;
  try {
    await discardLegacySession();
    if (!(await client.credentials.isSignedIn())) return { state: 'signed_out' };
    const store = (await client.credentials.describe()).store;
    storedIn = STORE_NAMES[store] ?? store;
  } catch (error) {
    return { state: 'unreachable', message: `This computer's credential store could not be used: ${errorText(error)}` };
  }

  const unverified = (): SpacesMcpStatus => {
    const code = verification?.code;
    return {
      state: 'unverified',
      ...(storedIn ? { storedIn } : {}),
      ...(code
        ? {
            code: {
              maskedEmail: code.request.maskedEmail,
              expiresAt: code.expiresAt,
              ...(code.attemptsLeft !== undefined ? { attemptsLeft: code.attemptsLeft } : {}),
              wrongCode: code.wrongCode,
            },
          }
        : {}),
    };
  };

  const session = client.getSession() as (SsoSession & { refreshExpiresAt?: number }) | undefined;
  const renewable = !!session?.refreshToken && !!session.refreshExpiresAt;
  const until = (renewable ? session?.refreshExpiresAt : session?.expiresAt) ?? 0;

  try {
    if (!(await client.credentials.isKeyVerified())) return unverified();
    const me = (await client.users.me()) as unknown as Record<string, unknown>;
    const name = me.displayName || me.name;
    const email = me.email;
    return {
      state: 'signed_in',
      until,
      renewsAutomatically: renewable,
      ...(storedIn ? { storedIn } : {}),
      ...(typeof email === 'string' ? { user: { name: typeof name === 'string' ? name : email, email } } : {}),
      ...(clawStatus() ? { claw: clawStatus() } : {}),
    };
  } catch (error) {
    if (error instanceof AuthError) return { state: 'invalid' };
    // Registered once, but Spaces no longer has the key
    if (error instanceof SdkError && error.code === 'verification_required') return unverified();
    return { state: 'unreachable', message: errorText(error) };
  }
}

/**
 * Sign the Spaces MCP out on this computer: end the sign-in on Spaces and remove it from the
 * credential store. When Spaces cannot be told (offline, or an error), the sign-in is removed
 * from the store anyway (`force`): the person asked to sign out here, and a sign-in kept
 * against that wish is worse. The session then lasts on Spaces until it expires, and the
 * result says so. A cookie already issued stays valid on Spaces until it expires either way;
 * nothing here holds it any more, and running MCP servers keep theirs only until Spaces
 * refuses it.
 */
export async function signOutSpacesMcp(): Promise<SpacesMcpSignOutResult> {
  cancelVerification();
  forgetClaw();
  try {
    await discardLegacySession();
    const client = mcpClient(spacesMcpBaseUrl());
    try {
      await client.credentials.logout();
      return { ok: true, status: { state: 'signed_out' } };
    } catch (error) {
      errorLogger.warn('[spaces-mcp] Spaces could not end the sign-in; removing it from this computer', { error: errorText(error) });
      await client.credentials.logout({ force: true });
      return {
        ok: true,
        status: { state: 'signed_out' },
        notice:
          'Signed out on this computer. Xyne Spaces could not be reached to end the session, so it stays valid there until it expires.',
      };
    }
  } catch (error) {
    errorLogger.warn('[spaces-mcp] Sign-out failed', { error: errorText(error) });
    return { ok: false, message: `Could not sign out: ${errorText(error)}` };
  }
}

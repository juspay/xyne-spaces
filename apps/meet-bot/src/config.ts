import { X509Certificate, createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { kmsSecret } from "./kmsSecrets.js";
import { kmsSigner, localSigner } from "./signer.js";
import type { SsoConfig } from "./sso.js";

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const envFile = path.join(APP_ROOT, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

function int(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  return value;
}

function httpsUrl(name: string, value: string): string {
  if (!/^https:\/\//i.test(value)) throw new Error(`${name} must be an https URL`);
  return value;
}

function url(name: string, fallback: string, schemes: RegExp): string {
  const value = process.env[name]?.trim() || fallback;
  if (!schemes.test(value)) throw new Error(`${name} has the wrong scheme`);
  return value.replace(/\/+$/, "");
}

export const DEFAULT_SSO_DIR = path.join(APP_ROOT, "sso");
/** Placeholder sign-in URL: it never has to exist, the bot answers it in its own browser. */
export const DEFAULT_SSO_SIGN_IN_URL = "https://sso.xyne-automatic.internal/saml/sign-in";

/** A PEM: `<name>` (contents, `\n` allowed), else the file `<name>_FILE`, else `fallbackFile`. */
function pem(name: "SSO_PRIVATE_KEY" | "SSO_CERTIFICATE", fallbackFile: string): string | null {
  const inline = process.env[name]?.trim();
  if (inline) return inline.replace(/\\n/g, "\n");
  const file = process.env[`${name}_FILE`]?.trim() || fallbackFile;
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/**
 * The SSO sign-in of the bot account, or null when SSO_EMAIL isn't set. Checks the key and
 * certificate up front, so a broken setup fails at startup, not in a meeting. The key is in Cloud
 * KMS (SSO_KMS_KEY_VERSION); one in a file is for laptops, and refused in production.
 */
async function loadSso(): Promise<SsoConfig | null> {
  const email = process.env.SSO_EMAIL?.trim();
  if (!email) return null;
  const certificate = pem("SSO_CERTIFICATE", path.join(DEFAULT_SSO_DIR, "idp-cert.pem"));
  if (!certificate) throw new Error("SSO_EMAIL is set but the SSO certificate is missing: run `pnpm --filter meet-bot sso:setup`");
  const cert = new X509Certificate(certificate);
  if (Date.parse(cert.validTo) <= Date.now()) throw new Error(`The SSO certificate expired on ${cert.validTo}`);

  const version = process.env.SSO_KMS_KEY_VERSION?.trim();
  if (!version && process.env.NODE_ENV === "production") throw new Error("SSO_KMS_KEY_VERSION is required in production");
  const privateKey = version ? null : pem("SSO_PRIVATE_KEY", path.join(DEFAULT_SSO_DIR, "idp-key.pem"));
  if (!version && !privateKey) throw new Error("Set SSO_KMS_KEY_VERSION, or run `pnpm --filter meet-bot sso:setup` for a local key");
  const kms = version ? await kmsSigner(version) : null;
  const publicKey = kms ? await kms.publicKey() : createPublicKey(createPrivateKey(privateKey!));
  if (!publicKey.equals(cert.publicKey)) throw new Error("The SSO certificate isn't the SSO key's");

  const googleEntityId = process.env.SSO_GOOGLE_ENTITY_ID?.trim();
  const googleAcsUrl = process.env.SSO_GOOGLE_ACS_URL?.trim();
  if (!googleEntityId || !googleAcsUrl) {
    throw new Error("Set SSO_GOOGLE_ENTITY_ID and SSO_GOOGLE_ACS_URL to the Google SSO profile's Entity ID and ACS URL");
  }
  const signInUrl = httpsUrl("SSO_SIGN_IN_URL", process.env.SSO_SIGN_IN_URL?.trim() || DEFAULT_SSO_SIGN_IN_URL);
  return {
    email,
    signInUrl,
    entityId: process.env.SSO_ENTITY_ID?.trim() || signInUrl,
    signer: kms ?? localSigner(privateKey!),
    certificate,
    googleEntityId: httpsUrl("SSO_GOOGLE_ENTITY_ID", googleEntityId),
    googleAcsUrl: httpsUrl("SSO_GOOGLE_ACS_URL", googleAcsUrl),
  };
}

export interface Config {
  port: number;
  /** What the backend shows the bot (MEET_BOT_API_KEY). */
  apiKey: string;
  /** What the bot shows the backend (MEET_BOT_CALLBACK_KEY). */
  callbackKey: string;
  /** Where the backend is; callbacks go only here, never to a URL a request names. */
  backendUrl: string;
  /** How the bot signs its Google account in (src/sso.ts); null when SSO_EMAIL isn't set. */
  sso: SsoConfig | null;
  /**
   * The name Meet shows for the bot's own account (BOT_DISPLAY_NAME, else BOT_NAME): its
   * tile is never credited as a speaker.
   */
  botDisplayName: string;
  /**
   * The Meet relay (MEET_RELAY_URL, `ws://<relay>:3024/meet`): it hears the meeting in the bot's place,
   * and is Chrome's only way out.
   */
  meetRelayUrl: string;
  /** Where browsers are borrowed (MEET_RUNNER_URL): a name with the address of every free runner. */
  runnerUrl: string;
  maxConcurrentSessions: number;
  waitingRoomTimeoutMs: number;
  aloneTimeoutMs: number;
  /** How long the bot waits for anyone else to join before leaving. */
  nobodyJoinedTimeoutMs: number;
  maxMeetingMs: number;
}

export async function loadConfig(): Promise<Config> {
  return {
    port: int("PORT", 3010),
    apiKey: (kmsSecret("MEET_BOT_API_KEY") ?? process.env.MEET_BOT_API_KEY)?.trim() ?? "",
    callbackKey: (kmsSecret("MEET_BOT_CALLBACK_KEY") ?? process.env.MEET_BOT_CALLBACK_KEY)?.trim() ?? "",
    backendUrl: (process.env.BACKEND_URL?.trim() ?? "").replace(/\/+$/, ""),
    sso: await loadSso(),
    botDisplayName: (process.env.BOT_DISPLAY_NAME ?? process.env.BOT_NAME ?? "Xyne Automatic").trim(),
    meetRelayUrl: url("MEET_RELAY_URL", "ws://127.0.0.1:3024/meet", /^wss?:\/\//i),
    runnerUrl: url("MEET_RUNNER_URL", "http://127.0.0.1:3011", /^http:\/\//i),
    maxConcurrentSessions: int("MAX_CONCURRENT_SESSIONS", 4),
    waitingRoomTimeoutMs: int("WAITING_ROOM_TIMEOUT_SECONDS", 600) * 1000,
    aloneTimeoutMs: int("ALONE_TIMEOUT_SECONDS", 60) * 1000,
    nobodyJoinedTimeoutMs: int("NOBODY_JOINED_TIMEOUT_SECONDS", 900) * 1000,
    maxMeetingMs: int("MAX_MEETING_MINUTES", 240) * 60_000,
  };
}

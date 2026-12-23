import { X509Certificate, createPrivateKey } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type TransitKey, transitKey } from "./callKey.js";
import { kmsSecret } from "./kmsSecrets.js";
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

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  return raw === "1" || raw === "true" || raw === "yes";
}

function httpsUrl(name: string, value: string): string {
  if (!/^https:\/\//i.test(value)) throw new Error(`${name} must be an https URL`);
  return value;
}

function proxyFromEnv(): Config["browserProxy"] {
  const server = process.env.BROWSER_PROXY?.trim();
  if (!server) return undefined;
  const bypass = (process.env.NO_PROXY ?? process.env.no_proxy)?.trim();
  return bypass ? { server, bypass } : { server };
}

function meetRelayUrl(): string | undefined {
  const value = process.env.MEET_RELAY_URL?.trim() || undefined;
  if (value && !/^wss?:\/\//i.test(value)) throw new Error("MEET_RELAY_URL must be a ws:// URL");
  return value;
}

export const DEFAULT_SSO_DIR = path.join(APP_ROOT, "sso");
/** Placeholder sign-in URL: it never has to exist, the bot answers it in its own browser. */
export const DEFAULT_SSO_SIGN_IN_URL = "https://sso.xyne-automatic.internal/saml/sign-in";

/**
 * A PEM: decrypted from KMS at startup (kmsSecrets.ts), else `<name>` (contents, `\n`
 * allowed), else the file `<name>_FILE`, else `fallbackFile`.
 */
function pem(name: "SSO_PRIVATE_KEY" | "SSO_CERTIFICATE", fallbackFile: string): string | null {
  const inline = (kmsSecret(name) ?? process.env[name])?.trim();
  if (inline) return inline.replace(/\\n/g, "\n");
  const file = process.env[`${name}_FILE`]?.trim() || fallbackFile;
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

/**
 * The SSO sign-in of the bot account, or null when SSO_EMAIL isn't set. Checks the
 * key and certificate up front, so a broken setup fails at startup, not in a meeting.
 */
function loadSso(): SsoConfig | null {
  const email = process.env.SSO_EMAIL?.trim();
  if (!email) return null;
  const privateKey = pem("SSO_PRIVATE_KEY", path.join(DEFAULT_SSO_DIR, "idp-key.pem"));
  const certificate = pem("SSO_CERTIFICATE", path.join(DEFAULT_SSO_DIR, "idp-cert.pem"));
  if (!privateKey || !certificate) {
    throw new Error("SSO_EMAIL is set but the SSO key or certificate is missing: run `pnpm --filter meet-bot sso:setup`");
  }
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(certificate);
    if (!cert.checkPrivateKey(createPrivateKey(privateKey))) throw new Error("they are not a pair");
  } catch (error) {
    throw new Error(`SSO key or certificate is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (Date.parse(cert.validTo) <= Date.now()) throw new Error(`The SSO certificate expired on ${cert.validTo}`);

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
    privateKey,
    certificate,
    googleEntityId: httpsUrl("SSO_GOOGLE_ENTITY_ID", googleEntityId),
    googleAcsUrl: httpsUrl("SSO_GOOGLE_ACS_URL", googleAcsUrl),
  };
}

/**
 * The bot's pinned transit key, which opens the call keys the encryption service issues to
 * it (role `meet-bot`): MEET_BOT_TRANSIT_CLIENT_KEY (from KMS in the cluster) and the service's
 * public keys, MEET_BOT_TRANSIT_SERVER_KEYS. Null when neither is set: then only a key the
 * backend derives (local runs) can be opened, and a service-issued one is refused.
 */
function loadTransitKey(): TransitKey | null {
  const client = (kmsSecret("MEET_BOT_TRANSIT_CLIENT_KEY") ?? process.env.MEET_BOT_TRANSIT_CLIENT_KEY)?.trim();
  const servers = process.env.MEET_BOT_TRANSIT_SERVER_KEYS?.trim();
  if (!client && !servers) return null;
  if (!client || !servers) throw new Error("Set both MEET_BOT_TRANSIT_CLIENT_KEY and MEET_BOT_TRANSIT_SERVER_KEYS, or neither");
  return transitKey(client, servers);
}

export interface Config {
  port: number;
  /** Shared with the backend (its MEET_BOT_API_KEY): on requests to the bot and on callbacks. */
  apiKey: string;
  /** Where the backend is; callbacks go only here, never to a URL a request names. */
  backendUrl: string;
  /** Opens the call keys the encryption service issues to the bot; null without one (loadTransitKey). */
  transit: TransitKey | null;
  /** How the bot signs its Google account in (src/sso.ts); null when SSO_EMAIL isn't set. */
  sso: SsoConfig | null;
  /**
   * The name Meet shows for the bot's own account (BOT_DISPLAY_NAME, else BOT_NAME): its
   * tile is never credited as a speaker.
   */
  botDisplayName: string;
  chromePath: string | undefined;
  browserChannel: string | undefined;
  muteAudio: boolean;
  /**
   * The gateway's Meet relay (MEET_RELAY_URL, `ws://<gateway>:3023/meet`): it hears the meeting, and
   * the bot has none of its audio. Unset, the bot captures the audio and publishes it to LiveKit.
   */
  meetRelayUrl: string | undefined;
  /**
   * The outbound proxy Chrome uses for Google sign-in and Meet (BROWSER_PROXY), with NO_PROXY's
   * hosts going direct; undefined means Chrome's own default. Its own setting, not HTTPS_PROXY,
   * so a proxy set for other tools on a laptop doesn't reroute Chrome. In the cluster it is the
   * only way out: the gateway (port 3023) with the Meet relay, else Squid.
   */
  browserProxy: { server: string; bypass?: string } | undefined;
  /**
   * Chrome's own sandbox (CHROME_SANDBOX, default on). Chrome loads Meet, a third-party page,
   * in the process that holds the bot's secrets; off only where the sandbox can't start.
   */
  chromeSandbox: boolean;
  /**
   * Local docker only: the LiveKit URL the backend hands out can say "localhost",
   * which inside the container is the container itself (e.g. ws://livekit:7880).
   */
  livekitUrlOverride: string | undefined;
  maxConcurrentSessions: number;
  waitingRoomTimeoutMs: number;
  aloneTimeoutMs: number;
  /** How long the bot waits for anyone else to join before leaving. */
  nobodyJoinedTimeoutMs: number;
  maxMeetingMs: number;
}

export function loadConfig(): Config {
  const chromePath = process.env.CHROME_PATH?.trim() || undefined;
  return {
    port: int("PORT", 3010),
    apiKey: (kmsSecret("MEET_BOT_API_KEY") ?? process.env.MEET_BOT_API_KEY)?.trim() ?? "",
    backendUrl: (process.env.BACKEND_URL?.trim() ?? "").replace(/\/+$/, ""),
    transit: loadTransitKey(),
    sso: loadSso(),
    botDisplayName: (process.env.BOT_DISPLAY_NAME ?? process.env.BOT_NAME ?? "Xyne Automatic").trim(),
    chromePath,
    // Real Google Chrome looks like any desktop browser to Google; bundled Chromium is a fallback.
    browserChannel: chromePath ? undefined : process.env.BROWSER_CHANNEL?.trim() || "chrome",
    muteAudio: bool("MUTE_AUDIO", true),
    meetRelayUrl: meetRelayUrl(),
    browserProxy: proxyFromEnv(),
    chromeSandbox: bool("CHROME_SANDBOX", true),
    livekitUrlOverride: process.env.LIVEKIT_URL_OVERRIDE?.trim() || undefined,
    maxConcurrentSessions: int("MAX_CONCURRENT_SESSIONS", 4),
    waitingRoomTimeoutMs: int("WAITING_ROOM_TIMEOUT_SECONDS", 600) * 1000,
    aloneTimeoutMs: int("ALONE_TIMEOUT_SECONDS", 60) * 1000,
    nobodyJoinedTimeoutMs: int("NOBODY_JOINED_TIMEOUT_SECONDS", 900) * 1000,
    maxMeetingMs: int("MAX_MEETING_MINUTES", 240) * 60_000,
  };
}

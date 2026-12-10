import { X509Certificate, createPrivateKey } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SsoConfig } from "./sso.js";

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const envFile = path.join(APP_ROOT, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  return raw === "1" || raw === "true" || raw === "yes";
}

function httpsUrl(name: string, value: string): string {
  if (!/^https:\/\//i.test(value)) throw new Error(`${name} must be an https URL`);
  return value;
}

export const DEFAULT_SSO_DIR = path.join(APP_ROOT, "sso");
/** Placeholder sign-in URL: it never has to exist, the bot answers it in its own browser. */
export const DEFAULT_SSO_SIGN_IN_URL = "https://sso.xyne-automatic.internal/saml/sign-in";

/** A PEM from `<name>` (contents, `\n` allowed) or the file `<name>_FILE`, else `fallbackFile`. */
function pem(name: string, fallbackFile: string): string | null {
  const inline = process.env[name]?.trim();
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

export interface Config {
  /** How the bot signs its Google account in (src/sso.ts); null when SSO_EMAIL isn't set. */
  sso: SsoConfig | null;
  chromePath: string | undefined;
  browserChannel: string | undefined;
  muteAudio: boolean;
}

export function loadConfig(): Config {
  const chromePath = process.env.CHROME_PATH?.trim() || undefined;
  return {
    sso: loadSso(),
    chromePath,
    // Real Google Chrome looks like any desktop browser to Google; bundled Chromium is a fallback.
    browserChannel: chromePath ? undefined : process.env.BROWSER_CHANNEL?.trim() || "chrome",
    muteAudio: bool("MUTE_AUDIO", true),
  };
}

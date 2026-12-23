/**
 * Connector sign-ins the desktop app starts finish back in the app.
 *
 * The app opens a connector's consent page in the system browser, which has no Spaces session,
 * so claw-auth can't tell who finished it there. When the app starts a sign-in it keeps a random
 * secret and sends claw-auth only its hash; the browser's finish page hands the sign-in back by
 * deep link (xyne-spaces://oauth/finish), and the app finishes it with its own session and the
 * secret (claw-auth lib/oauth-state.ts). Only this app holds the secret, so a crafted deep link
 * finishes nothing.
 */
import { clawApiRequest } from './clawRequest';

const KEY = 'claw-oauth-handback';
const MAX_AGE_MS = 15 * 60 * 1000;

type Kept = Record<string, { secret: string; at: number }>;

function base64url(bytes: ArrayBuffer | Uint8Array): string {
  let text = '';
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function readKept(): Kept {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Kept;
    const now = Date.now();
    return Object.fromEntries(Object.entries(all).filter(([, v]) => now - v.at < MAX_AGE_MS));
  } catch {
    return {};
  }
}

function writeKept(kept: Kept): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // No storage: the browser's own sign-in step still finishes it.
  }
}

/** The `app` field of an OAuth authorize body: only in the desktop app. */
export async function appHandback(): Promise<{ scheme: string; proof: string } | undefined> {
  const scheme = window.electronAPI?.deepLinkScheme?.();
  if (!scheme || !window.electronAPI?.onClawOAuthFinish) return undefined;
  const secret = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const proof = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)));
  writeKept({ ...readKept(), [proof]: { secret, at: Date.now() } });
  return { scheme, proof };
}

/** Finishes a sign-in the system browser handed back: the connector's type and whether it connected. */
export async function finishHandback(
  id: string,
  proof: string,
): Promise<{ serverType: string; connected: boolean; error?: string } | null> {
  const kept = readKept();
  const secret = kept[proof]?.secret;
  if (!secret) return null;
  delete kept[proof];
  writeKept(kept);
  return clawApiRequest(`/oauth/finish/${encodeURIComponent(id)}`, {
    method: 'POST',
    body: JSON.stringify({ secret }),
  });
}

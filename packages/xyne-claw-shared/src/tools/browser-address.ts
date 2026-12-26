import type { ToolExecutionContext } from "./types.js";
import { checkWebEgress, type WebEgressFinding } from "./web-egress-guard.js";

const LOCAL_HOST = /^(?:localhost|.+\.localhost|127\.\d+\.\d+\.\d+|\[::1\])$/;

/** Sign-in and dashboard links run to a few thousand characters; Jev reads the whole address. */
const MAX_ADDRESS_CHARS = 16_000;

/** Microsoft's sign-in pages: learn.microsoft.com, "national clouds" and "Microsoft 365 URLs". */
const MICROSOFT_SIGN_IN = new Set([
  "https://login.microsoftonline.com",
  "https://login.microsoftonline.us",
  "https://login.partner.microsoftonline.cn",
  "https://login.microsoft.com",
  "https://login.live.com",
]);
const GOOGLE_SIGN_IN = "https://accounts.google.com";

const MAIL_ADDRESS = /^([a-z0-9._+-]{1,64})@((?:[a-z0-9-]+\.)+[a-z]{2,})$/i;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const GOOGLE_CLIENT_ID = /^\d{1,12}(-[a-z0-9_]+\.apps\.googleusercontent\.com)$/;

/** What the patterns read of a sign-in parameter, or null when they read it as it is. */
function signInValue(parsed: URL, name: string, value: string): string | null {
  // The two sides of the "@" are still read, each by itself.
  if (name === "login_hint" && parsed.protocol === "https:") return value.match(MAIL_ADDRESS)?.slice(1).join(" ") ?? null;
  if (name === "sessionid" && MICROSOFT_SIGN_IN.has(parsed.origin)) return UUID.test(value) ? "" : null;
  // The project number in front can pass for an identity number.
  if (name === "client_id" && parsed.origin === GOOGLE_SIGN_IN) return value.match(GOOGLE_CLIENT_ID)?.[1] ?? null;
  return null;
}

/** The address as the patterns read it: without what sign-in pages are given in a parameter of theirs, named once. */
function withoutSignInValues(parsed: URL): URL {
  const names = [...parsed.searchParams.keys()].map((name) => name.toLowerCase());
  const query = parsed.search.slice(1).split("&").map((pair) => {
    const [[name, value] = ["", ""]] = [...new URLSearchParams(pair)];
    if (names.filter((n) => n === name.toLowerCase()).length !== 1) return pair;
    const read = signInValue(parsed, name, value);
    return read === null ? pair : `${name}=${encodeURIComponent(read)}`;
  });
  const url = new URL(parsed);
  url.search = query.join("&");
  return url;
}

const SECRETS: Record<string, string> = {
  JWT: "a sign-in token",
  AWS_ACCESS_KEY_ID: "an access key, as download links signed for one person do",
  "URL credentials": "a user name or password",
  "credential parameter": "a password, key or token in one of its parameters",
};

/** A link with a secret is one for the person to open: the message says why, never what the secret is. */
function secretRefusal({ category, rule }: WebEgressFinding): string | null {
  if (category !== "a secret") return null;
  return `Blocked: this link carries ${SECRETS[rule] ?? "what looks like a password, key or token"}. Whoever has the link can use it, so it is not opened from here. ` +
    "Do not retry it encoded, split or reworded. Tell the user why it was not opened, and that they can open the link themselves.";
}

/**
 * Why a browser tool may not open `address`, or null: webfetch's patterns over the address, but
 * for what sign-in pages are given (`signInValue`), then Jev over all of it through the run's data
 * plane. webfetch's limits on a query's length and shape don't apply: a browser opens sign-in
 * pages and filtered dashboards. A local address stays on the machine the browser runs on, so it
 * isn't checked. The address is checked as the browser reads it (`href`).
 */
export async function refusedAddress(address: unknown, context: ToolExecutionContext | undefined): Promise<string | null> {
  const parsed = typeof address === "string" ? URL.parse(address) : null;
  if (!parsed || !/^https?:$/.test(parsed.protocol)) return "Error: url must be an absolute http(s) URL (starting with http:// or https://).";
  if (LOCAL_HOST.test(parsed.hostname)) return null;
  const refusal = await checkWebEgress({
    kind: "url",
    texts: [parsed.href],
    parsed,
    judge: context?.judgeWebEgressInRun,
    maxUrlChars: MAX_ADDRESS_CHARS,
    patternsRead: withoutSignInValues(parsed),
    refusal: secretRefusal,
  });
  return refusal && `Error: ${refusal}`;
}

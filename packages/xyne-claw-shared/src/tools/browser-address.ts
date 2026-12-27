import type { ToolExecutionContext } from "./types.js";
import { checkWebEgress, type WebEgressFinding } from "./web-egress-guard.js";

const LOCAL_HOST = /^(?:localhost|.+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\])$/;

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
/** Google's own pages that take the account to open them with (`authuser`). */
const GOOGLE_APPS = new Set(["accounts", "calendar", "chat", "console.cloud", "docs", "drive", "mail", "meet"].map((app) => `https://${app}.google.com`));
/** Ids with an "@" in them, on the pages of the service that made them: Teams conversations and Google's shared calendars. */
const TEAMS_ID = /(19(?::|%3A)[\w-]+)(?:@|%40)(thread\.(?:tacv2|v2|skype))(?![\w.-])/gi;
/** A Teams chat of two people, named by their two ids: digits in them can pass for a card or phone number. */
const TEAMS_CHAT_ID = /19(?::|%3A)[0-9a-f-]{36}_[0-9a-f-]{36}(?:@|%40)(unq\.gbl\.spaces)(?![\w.-])/gi;
const GOOGLE_CALENDAR_ID = /(?<![\w.#%-])([\w.#%-]+)(?:@|%40)((?:group(?:\.v)?|resource)\.calendar\.google\.com)(?![\w.-])/gi;
const SERVICE_IDS = new Map([
  ["https://teams.microsoft.com", TEAMS_ID],
  ["https://teams.cloud.microsoft", TEAMS_ID],
  ["https://teams.live.com", TEAMS_ID],
  ["https://calendar.google.com", GOOGLE_CALENDAR_ID],
]);

const MAIL_ADDRESS = /^([a-z0-9._+-]{1,64})@((?:[a-z0-9-]+\.)+[a-z]{2,})$/i;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const GOOGLE_CLIENT_ID = /^\d{1,12}(-[a-z0-9_]+\.apps\.googleusercontent\.com)$/;

/** What the patterns read of a sign-in parameter, or null when they read it as it is. */
function signInValue(parsed: URL, name: string, value: string): string | null {
  // The two sides of the "@" are still read, each by itself.
  if ((name === "login_hint" && parsed.protocol === "https:") || (name === "authuser" && GOOGLE_APPS.has(parsed.origin))) return value.match(MAIL_ADDRESS)?.slice(1).join(" ") ?? null;
  if (name === "sessionid" && MICROSOFT_SIGN_IN.has(parsed.origin)) return UUID.test(value) ? "" : null;
  // The project number in front can pass for an identity number.
  if (name === "client_id" && parsed.origin === GOOGLE_SIGN_IN) return value.match(GOOGLE_CLIENT_ID)?.[1] ?? null;
  return null;
}

/**
 * The address as the patterns read it: without what sign-in pages are given in a parameter of
 * theirs, named once; a service's own ids in two parts; a "+" after a word of the query as the space
 * it is, and the leading zeros of an id too short for a phone number left out of the path.
 */
function asPatternsRead(parsed: URL): URL {
  const named = new Map<string, number>();
  for (const name of parsed.searchParams.keys()) named.set(name.toLowerCase(), (named.get(name.toLowerCase()) ?? 0) + 1);
  const spaced = (text: string) => text.replace(/(?<=[a-z0-9])\+/gi, "%20");
  const query = parsed.search.slice(1).split("&").map((pair) => {
    const [[name, value] = ["", ""]] = [...new URLSearchParams(pair)];
    const read = named.get(name.toLowerCase()) === 1 ? signInValue(parsed, name, value) : null;
    return read === null ? spaced(pair) : `${name}=${encodeURIComponent(read)}`;
  });
  const ids = SERVICE_IDS.get(parsed.origin);
  const inTwo = (text: string) => (ids ? (ids === TEAMS_ID ? text.replace(TEAMS_CHAT_ID, "$1") : text).replace(ids, "$1%20$2") : text);
  const url = new URL(parsed);
  url.pathname = inTwo(parsed.pathname.replace(/(?<=\/)00+(?=\d{1,9}(?:\/|$))/g, ""));
  url.search = inTwo(query.join("&"));
  // In the part after "#" a "+" may be a plus: before a phone number with its country it stays.
  url.hash = parsed.hash.replace(/(?<=[a-z0-9])\+(?!\d{11}|[2-9]\d{9}(?!\d))/gi, "%20");
  return url;
}

const SECRETS: Record<string, string> = {
  JWT: "a sign-in token",
  AWS_ACCESS_KEY_ID: "an access key, as download links signed for one person do",
  "URL credentials": "a user name or password",
  "credential parameter": "a password, key or token in one of its parameters",
};

const THEY_CAN_OPEN_IT = "Tell the user why it was not opened, and that they can open the link themselves";

/** The person may still open the link: the message says why it wasn't, never what was found in it. */
function linkRefusal({ category, rule }: WebEgressFinding): string {
  if (category !== "a secret") {
    return `Blocked: this link appears to contain ${category} (${rule}), which is not sent to an external site from here. ` +
      `Do not retry it encoded, split or reworded. ${THEY_CAN_OPEN_IT} if they trust it.`;
  }
  return `Blocked: this link carries ${SECRETS[rule] ?? "what looks like a password, key or token"}. Whoever has the link can use it, so it is not opened from here. ` +
    `Do not retry it encoded, split or reworded. ${THEY_CAN_OPEN_IT}.`;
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
  // What is said below holds nothing of a page.
  const said = (why: string) => (context?.ownReply?.(), why);
  if (!parsed || !/^https?:$/.test(parsed.protocol)) return said("Error: url must be an absolute http(s) URL (starting with http:// or https://).");
  if (LOCAL_HOST.test(parsed.hostname)) return null;
  if (parsed.href.length > MAX_ADDRESS_CHARS) return said(`Error: the link is ${parsed.href.length} characters long (limit ${MAX_ADDRESS_CHARS}). ${THEY_CAN_OPEN_IT} if they trust it.`);
  const refusal = await checkWebEgress({
    kind: "url",
    texts: [parsed.href],
    parsed,
    judge: context?.judgeWebEgressInRun,
    maxUrlChars: MAX_ADDRESS_CHARS,
    patternsRead: asPatternsRead(parsed),
    refusal: linkRefusal,
  });
  return refusal && said(`Error: ${refusal}`);
}

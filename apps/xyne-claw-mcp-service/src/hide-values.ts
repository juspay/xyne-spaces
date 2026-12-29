import { base64, encodedForms, hideForms, longestFirst } from "xyne-claw-mcp-common/encoded-forms";

/** Error text without a connection's credential values: for replies and logs. */
export type Hide = (text: string) => string;

/** How deep credentials may be nested; a JSON text's own values too. */
const MAX_DEPTH = 20;
/** An object with more fields than this is no user name and password. */
const MAX_PAIRED = 20;

/** The strings in `v`, and the numbers that may be a secret, with the name of the field each is in (a list's items have the list's). */
function leaves(v: unknown, name = "", depth = 0): Array<[string, string]> {
  if (typeof v === "string") return [[name, v.trim()]];
  if (typeof v === "number") return SECRET_NAME.test(name) || v >= 100_000 ? [[name, String(v)]] : [];
  if (!v || typeof v !== "object") return [];
  if (depth >= MAX_DEPTH) throw new Error("the credentials are nested too deep");
  // A field that says nothing of its own is what the one around it is: { secret: { value } }.
  const named = (field: string) => (Array.isArray(v) || (SECRET_NAME.test(name) && !SAYS_ITSELF.test(field)) ? name : field);
  return Object.entries(v).flatMap(([field, inner]) => leaves(inner, named(field), depth + 1));
}

export const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const decoded = (text: string): string[] => {
  try {
    return [text, decodeURIComponent(text)];
  } catch {
    return [text];
  }
};
const isLong = (text: string): boolean => text.length >= 16;
const SECRET_NAME = /key|token|secret|pass|pwd|sig|credential|cookie|session|auth(?!or(?!iz)|source|mechanism|method|_uri|_provider|type)/i;
const ADDRESS_NAME = /domain$|ur[il]$|mail$/i;
const PLAIN_NAME = /^type$|(?<!session_?|\bs)id$|project|user|host/i;
const SAYS_ITSELF = new RegExp(`${ADDRESS_NAME.source}|${PLAIN_NAME.source}|name$|port$`, "i");
/** A part that is a word other text uses, a boolean or a port is not hidden on its own. */
const COMMON = /^(?:true|false|null|none|admin|administrator|root|user|username|password|guest|default|test|public|private|read|write|database|localhost|postgres|mongodb|\d{1,5})$/i;

/** The sign-in, the password, and the secret query values and long path segments of a URL or a connection string (which may name several hosts). */
function urlParts(value: string): string[] {
  const [, scheme = "", authority = "", rest = ""] = /^(?:jdbc:)?([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^]*)$/i.exec(value) ?? [];
  if (!scheme) return [];
  const [path = "", query = ""] = rest.split(/\?([^]*)/);
  // A connection string's password may hold a "/" or "?" of its own.
  const signedIn = /^https?$/i.test(scheme) ? authority : authority + ((authority + path).includes("@") ? path : rest);
  const signIn = signedIn.slice(0, Math.max(0, signedIn.lastIndexOf("@")));
  const [user = "", password = ""] = signIn.split(/:([^]*)/);
  const params = query.split(/[&#]/).map((param) => param.split(/=([^]*)/)).flatMap(([name = "", v = ""]) => (isLong(v) || SECRET_NAME.test(name) ? [v] : []));
  // A token may be the whole sign-in, or stand where the user name does, with a short word for a password.
  const token = isLong(user) || (/^https?$/i.test(scheme) && (!password || /^x(?:-[a-z-]+)?$/i.test(password))) ? [user] : [];
  return [...(password ? [signIn, password] : []), ...token, ...params, ...path.split("/").filter(isLong)].flatMap(decoded);
}

/** The strings of a JSON value that hold a secret, by their field's name, or by their length when the name says nothing. */
function jsonSecrets(v: unknown): string[] {
  return leaves(v).flatMap(([name, text]) => {
    if (ADDRESS_NAME.test(name)) return urlParts(text);
    return SECRET_NAME.test(name) || (isLong(text) && !PLAIN_NAME.test(name)) ? [text] : [];
  });
}

/** `Bearer <token>` and `Basic <pair>`: what follows, and what the pair holds. */
function headerParts(value: string): string[] {
  const [, scheme = "", credential = ""] = /^(Basic|Bearer|Token|ApiKey|Bot)\s+(\S+)$/i.exec(value) ?? [];
  if (!/^Basic$/i.test(scheme)) return [credential];
  const pair = Buffer.from(credential, "base64").toString();
  return [credential, pair, pair.slice(pair.indexOf(":") + 1)];
}

/** The secrets among `name=value` settings (a DSN, a cookie). */
const settings = (value: string): string[] =>
  [...value.matchAll(/([\w.-]{1,100})\s?=\s?("[^"]*"|'[^']*'|[^\s;&,]+)/g)].flatMap(([, name = "", text = ""]) => {
    const bare = text.replace(/^(["'])([^]*)\1$/, "$2");
    return SECRET_NAME.test(name) || (isLong(bare) && !PLAIN_NAME.test(name) && !ADDRESS_NAME.test(name)) ? [bare] : [];
  });

/** What a value holds that may turn up without the rest of it: a JSON text's secrets, a URL's or a header's parts, settings, the items of a list or a text's lines. */
function parts(value: string, depth = 0): string[] {
  const json = /^\s*[[{]/.test(value) ? parseJson(value) : undefined;
  let inner: string[] = [];
  try {
    if (depth < 3) inner = jsonSecrets(json);
  } catch {
    // Nested too deep to tell: the text itself is hidden.
  }
  const address = /^(?:jdbc:)?[a-z][a-z0-9+.-]*:\/\//i.test(value);
  const items = json === undefined && !address ? [...settings(value), ...[/\\n|\r?\n/, /\\n|[\s,;]+/].flatMap((between) => value.split(between)).map((item) => item.trim()).filter((item) => item !== value && isLong(item))] : [];
  return [...inner, ...inner.flatMap((part) => parts(part, depth + 1)), ...urlParts(value), ...headerParts(value), ...items].filter((part) => !COMMON.test(part));
}

/** Two fields of one object as a Basic header carries them (`username:token`), whichever of them those are; one may be empty. */
function basicPairs(v: unknown): string[] {
  if (!v || typeof v !== "object") return [];
  const fields = Object.values(v);
  const values = fields.flatMap((field) => (typeof field === "string" && field.trim() ? [field.trim()] : []));
  const pairs = values.length > MAX_PAIRED ? [] : values.flatMap((user, i) => values.flatMap((password, j) => (i === j ? [] : encodedForms(`${user}:${password}`))));
  const alone = values.filter((value) => value.length >= 4).flatMap((value) => [...base64(`${value}:`), ...base64(`:${value}`)]);
  return [...pairs, ...alone, ...fields.flatMap(basicPairs)];
}

/**
 * Hides each value, and the secret parts of a composite one, as it is and as a header, URL, form or
 * JSON text carries it. Of the headers a request sends, those that sign it in.
 */
export function hideValues(credentials: Record<string, unknown>, headers: Record<string, string> = {}): Hide {
  const signIn = Object.entries(headers).filter(([name]) => SECRET_NAME.test(name)).map(([, value]) => value);
  const forms = [...leaves(credentials).map(([, text]) => text), ...signIn]
    .flatMap((v) => [v, ...parts(v)])
    .filter((v) => v.length >= 4)
    .flatMap(encodedForms)
    .concat(basicPairs(credentials));
  const ordered = longestFirst(forms);
  return (text) => hideForms(text, ordered);
}

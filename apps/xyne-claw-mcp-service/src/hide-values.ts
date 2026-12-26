import { encodedForms, hideForms } from "xyne-claw-mcp-common/encoded-forms";

/** Error text without a connection's credential values: for replies and logs. */
export type Hide = (text: string) => string;

const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v.trim()] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];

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
const SECRET_NAME = /key|token|secret|pass|pwd|sig|credential/i;
const ADDRESS_NAME = /domain$|ur[il]$|mail$/i;
const PLAIN_NAME = /^type$|id$|project|user|host/i;
/** A part that is a word other text uses, a boolean or a port is not hidden on its own. */
const COMMON = /^(?:true|false|null|none|admin|administrator|root|user|username|password|guest|default|test|public|private|read|write|database|localhost|postgres|mongodb|\d{1,5})$/i;

/** The sign-in, the password, and the secret query values and long path segments of a URL or a connection string (which may name several hosts). */
function urlParts(value: string): string[] {
  const [, scheme = "", authority = "", rest = ""] = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^]*)$/i.exec(value) ?? [];
  if (!scheme) return [];
  const [path = "", query = ""] = rest.split(/\?([^]*)/);
  // A connection string's password may hold a "/" of its own.
  const signedIn = /^https?$/i.test(scheme) ? authority : authority + path;
  const signIn = signedIn.slice(0, Math.max(0, signedIn.lastIndexOf("@")));
  const [user = "", password = ""] = signIn.split(/:([^]*)/);
  const params = query.split(/[&#]/).map((param) => param.split(/=([^]*)/)).flatMap(([name = "", v = ""]) => (isLong(v) || SECRET_NAME.test(name) ? [v] : []));
  // A token may be the whole sign-in, without a password.
  return [...(password ? [signIn, password] : [user].filter(isLong)), ...params, ...path.split("/").filter(isLong)].flatMap(decoded);
}

/** The strings of a JSON value that hold a secret, by their field's name, or by their length when the name says nothing. */
function jsonSecrets(v: unknown, name = ""): string[] {
  if (typeof v === "string" && ADDRESS_NAME.test(name)) return urlParts(v.trim());
  if (typeof v === "string") return SECRET_NAME.test(name) || (isLong(v) && !PLAIN_NAME.test(name)) ? [v.trim()] : [];
  return v && typeof v === "object" ? Object.entries(v).flatMap(([field, inner]) => jsonSecrets(inner, Array.isArray(v) ? name : field)) : [];
}

/** What a value holds that may turn up without the rest of it: a JSON text's secrets, a URL's parts, a longer text's lines. */
function parts(value: string): string[] {
  const inner = /^[[{]/.test(value) ? jsonSecrets(parseJson(value)) : [];
  const lines = value.split("\n");
  return [...inner, ...inner.flatMap(parts), ...urlParts(value), ...(lines.length > 1 ? lines.map((line) => line.trim()).filter(isLong) : [])].filter((part) => !COMMON.test(part));
}

/** Two fields of one object as a Basic header carries them (`username:token`), whichever of them those are. */
function basicPairs(v: unknown): string[] {
  if (!v || typeof v !== "object") return [];
  const fields = Object.values(v);
  const values = fields.flatMap((field) => (typeof field === "string" && field.trim() ? [field.trim()] : []));
  const pairs = values.flatMap((user, i) => values.flatMap((password, j) => (i === j ? [] : encodedForms(`${user}:${password}`))));
  return [...pairs, ...fields.flatMap(basicPairs)];
}

/** Hides each value, and the secret parts of a composite one, as it is and as a header, URL, form or JSON text carries it. */
export function hideValues(credentials: Record<string, unknown>): Hide {
  const forms = strings(credentials)
    .flatMap((v) => [v, ...parts(v)])
    .filter((v) => v.length >= 4)
    .flatMap(encodedForms)
    .concat(basicPairs(credentials));
  return (text) => hideForms(text, forms);
}

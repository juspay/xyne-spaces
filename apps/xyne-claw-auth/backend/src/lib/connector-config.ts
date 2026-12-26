/**
 * What a custom connector's HTTP config may hold, and how the audit log shows it. Credentials are
 * fields of the connector's credential form, written `{{field}}` (or `{{b64:field}}`) in its headers and URL.
 */
import type { Prisma } from "@prisma/client";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Header and URL parameter names that carry a credential. */
const SECRET_NAME =
  /^(key|code)$|(^|[-_])(auth|authorization|cookie|sig|signature|pat)$|(api[-_]?key|access[-_]?key|token|secret|password|credentials?)$|(?<!sort|project|idempotency)[-_]key$/i;
const FIELD = /\{\{([^{}]+)\}\}/g;
/** A credential's value: `{{field}}`s only, after one of these scheme words at most. */
const FIELDS_ONLY =
  /^\s*((bearer|basic|token|key|api-?key|bot|oauth|ssws|geniekey|zoho-oauthtoken|klaviyo-api-key|deepl-auth-key)\s+)?(\{\{[^{}]+\}\}[:;,\s]*)+$/i;
/** A Cookie header's value: each cookie by its name. */
const COOKIE_FIELDS = /^\s*(([\w.-]+=)?\{\{[^{}]+\}\}[;\s]*)+$/;
const QUERY_VALUE = /[?&]([^=&#?]+)=([^&#]*)/g;
const headersOf = (http: Record<string, unknown>) => Object.entries(isRecord(http["headers"]) ? http["headers"] : {});
const fieldsIn = (text: unknown) => String(text).match(FIELD)?.join(" ");

/** Whether `url` names a login (`https://user:password@host`), its `{{field}}`s taken as any text. */
function hasLogin(url: string): boolean {
  try {
    const { username, password } = new URL(url.replace(FIELD, "x"));
    return username !== "" || password !== "";
  } catch {
    return false;
  }
}

/** Why `http` can't be saved as it is: a credential typed into a header or the URL, or a `{{…}}` that is no field of `form`. */
function credentialError(http: Record<string, unknown>, form: unknown): string | null {
  const url = String(http["url"] ?? "");
  if (hasLogin(url)) return "Leave the login out of the URL: send credentials in a header, from a credential field";
  const headers = headersOf(http);
  const parameters = [...url.matchAll(QUERY_VALUE)].map(([, name, value]) => [name!, value] as const);
  const typed = (name: string, value: unknown) =>
    SECRET_NAME.test(name) && String(value ?? "").trim() !== "" && !(/^cookie$/i.test(name) ? COOKIE_FIELDS : FIELDS_ONLY).test(String(value));
  const name = [...headers, ...parameters].find(([n, v]) => typed(n, v))?.[0];
  if (name) return `The value of "${name}" can't be typed here. In Claw's web app, add a credential field for it and write its {{field}} instead, for example Bearer {{token}}.`;
  const fields = new Set((isRecord(form) && Array.isArray(form["fields"]) ? form["fields"] : []).map((f: unknown) => (isRecord(f) ? f["name"] : undefined)));
  const used = [url, ...headers.map(([, value]) => String(value))].flatMap((text) => [...text.matchAll(FIELD)].map(([, field]) => field!.trim().replace(/^b64:/, "")));
  return used.every((field) => fields.has(field)) ? null : "Every {{field}} in the headers and the URL must be a credential field of this connector. Add the missing one in Claw's web app.";
}

/** `url` for the audit log: its origin and the names of its parameters. */
export function shownUrl(url: string): string {
  const names = [...url.matchAll(QUERY_VALUE)].map(([, name]) => name);
  const origin = /^\s*([a-z][a-z0-9+.-]*:\/\/)(?:[^/?#]*@)?([^/?#]*)/i.exec(url);
  return `${origin ? `${origin[1]}${origin[2]}` : (fieldsIn(url) ?? "•••")}${names.length ? `?${names.join("&")}` : ""}`;
}

/** A connector's HTTP config for the audit log: its shape, with each header's `{{field}}`s and no typed value. */
export function shownHttpConfig(template: unknown): Prisma.InputJsonValue | null {
  if (!isRecord(template)) return null;
  const headers = Object.fromEntries(headersOf(template).map(([name, value]) => [name, fieldsIn(value) ?? "•••"]));
  return { url: shownUrl(String(template["url"] ?? "")), headers };
}

/**
 * A custom connector's config: http only. A stdio connector would spawn a process inside the
 * gateway from database text, so stdio connectors exist only as code-reviewed adapters.
 */
export function validateConnectorConfig(input: {
  /** The registry row's address, when it is saved beside the template's. */
  url?: string;
  transport: "stdio" | "http";
  launchConfigTemplate?: Prisma.InputJsonValue | undefined;
  httpConfigTemplate?: Prisma.InputJsonValue | undefined;
  credentialForm?: unknown;
}): string | null {
  if (input.transport === "stdio" || input.launchConfigTemplate) {
    return "stdio connectors cannot be registered via the API. Add a code-reviewed static adapter, or register an http (remote) MCP connector instead.";
  }
  const http: unknown = input.httpConfigTemplate;
  if (!isRecord(http)) return "http transport requires HTTP Config JSON";
  const url = http["url"];
  if (typeof url !== "string" || url.trim().length === 0) return "HTTP Config JSON must include non-empty url";
  if (!url.includes("{{") && !isAbsoluteHttpUrl(url)) return "HTTP Config JSON url must be an absolute http(s) URL";
  return credentialError(http, input.credentialForm) ?? (input.url === undefined ? null : credentialError({ url: input.url }, input.credentialForm));
}

/**
 * An admin's change that needs their passkey (claw-auth lib/admin-passkey.ts). A page sends its
 * request as any other; claw-auth checks it and answers 403 `admin-passkey-required` with the action
 * and target it wants approved. `sendApproved` then asks the passkey for them and sends the request once more.
 *
 * CHANGES lists what may be approved this way: the request it belongs to, the target and the words the
 * admin reads. Target and words are both made here, from the request itself and what its page `shown`;
 * claw-auth's answer only has to match. Each button names the action it `approves`: another one, one of
 * another request or for another target is refused, so claw-auth can't have something else approved. What the data plane
 * itself acts on (the list of admins, a connector's address, copying a key) has purposes of its own and never goes through here.
 */
import { z } from "zod";
import { clawOrg, type deviceClient, forgetClawOrg, listTarget, PASSKEY_SETUP_FAILURES, sha256Hex } from "./device";
import { HttpError } from "./util";

/** The request's own fields (path, query, JSON body) over what its page showed. A missing one refuses the change. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each entry of CHANGES knows its route's body
type Fields = any;
/** What an id is called, next to the id. */
type Who = (id: string) => string;
const ROLES = ["org-admin", "agent-admin"] as const;

interface Change {
  roles: readonly (typeof ROLES)[number][];
  on: readonly string[];
  target: (f: Fields) => string | Promise<string>;
  words: (f: Fields, who: Who) => string;
  /** For two actions on one route: whether the request is this one. */
  when?: (f: Fields) => boolean;
}

const agentAdmin = (on: string | readonly string[], target: Change["target"], words: Change["words"], when?: Change["when"]): Change => ({ roles: ["agent-admin"], on: [on].flat(), target, words, ...(when ? { when } : {}) });
const orgAdmin = (...change: Parameters<typeof agentAdmin>): Change => ({ ...agentAdmin(...change), roles: ["org-admin"] });

/** What has a handle is named by its id too: a handle can move to another one. */
const handle = (f: Fields) => `${f.id} ${f.slug}`;
const named = (f: Fields) => `${f.id} ${f.name}`;
/** The SHA-256 of the JSON of what is sent: one approval of exactly that content. */
export const contentTarget = (content: unknown) => sha256Hex(JSON.stringify(content));
const requested = (f: Fields) => (f.targetType === "skill" ? { kind: "skill", id: f.skillId, slug: f.skillSlug } : { kind: "agent", id: f.agentId, slug: f.agentSlug });
/** The people or agents of a list, as the page names them: each must have a name there. */
const listed = (ids: string[], names: Record<string, string>) =>
  ids.map((id) => names[id] ?? refuse()).join(", ");

const window = (f: Fields) => ("backfill" in f && f.backfill ? ` ${f.backfill.from} ${f.backfill.to}` : "");
const dates = (f: Fields) => (window(f) ? ` (memories from ${new Date(f.backfill.from).toLocaleDateString()} to ${new Date(f.backfill.to).toLocaleDateString()})` : "");
const twin = <C extends string>(change: C, words: string) => ({
  [`digital-twin-${change}`]: orgAdmin(`POST /admin/digital-twin/users/:userId/${change}`, (f) => `${f.userId}${window(f)}`, (f, who) => `${words} ${who(f.userId)}${dates(f)}`),
  [`digital-twin-${change}-list`]: orgAdmin("POST /admin/digital-twin/users/list", async (f) => `${await listTarget(f.userIds)}${window(f)}`, (f) => `${words} ${f.userIds.length} people: ${listed(f.userIds, f.names)}${dates(f)}`, (f) => f.change === change),
}) as Record<`digital-twin-${C}` | `digital-twin-${C}-list`, Change>;

const roleWords = (role: string) => (role === "SEARCH_EVAL_ACCESS" ? "access to Search Evals" : `the role ${role}`);
const EVERYONE = "which everyone can use";
export const CHANGES = {
  "agent-delete": agentAdmin("DELETE /agents/:slug", handle, (f) => `delete the agent ${f.slug}`),
  "agent-promote": agentAdmin("POST /agents/:slug/promote", handle, (f) => `make the agent ${f.slug} available to everyone`),
  "agent-demote": agentAdmin("POST /agents/:slug/demote", handle, (f) => `make the agent ${f.slug} personal again`),
  "agent-share": agentAdmin("POST /agents/:slug/shares", (f) => `${handle(f)} ${f.userId} ${f.role}`, (f, who) => `share the agent ${f.slug} with ${who(f.userId)} as ${f.role.toLowerCase()}`),
  "agent-transfer": agentAdmin("POST /agents/:slug/transfer-ownership", (f) => `${handle(f)} ${f.newOwnerUserId}`, (f, who) => `make ${who(f.newOwnerUserId)} the owner of the agent ${f.slug}`),
  "clone-approve": agentAdmin("POST /agents/clone-requests/:requestId/approve", (f) => `${f.agentId} ${f.agentSlug} ${f.requesterId}`, (f, who) => `give ${who(f.requesterId)} their own copy of the agent ${f.agentSlug}`),
  "request-approve": agentAdmin(
    "POST /agents/requests/:requestId/approve",
    (f) => `${f.requestType} ${requested(f).kind} ${handle(requested(f))}`,
    (f) => `${f.requestType === "push_to_global" ? "make" : `approve the request ${f.requestType} for`} the ${requested(f).kind} ${requested(f).slug}${f.requestType === "push_to_global" ? " available to everyone" : ""}`,
  ),
  // Also by giving the agent a key of its own, typed or by signing in.
  "shared-key-unbind": agentAdmin(["DELETE /agents/:slug/provider-credentials/:provider", "POST /agents/:slug/provider-credentials", "POST /agents/:slug/provider-credentials/:provider/oauth/start", "POST /agents/:slug/provider-credentials/:provider/github-login"], (f) => `${f.sharedCredentialId} ${f.id}`, (f) => `take the agent ${f.slug} off the shared ${f.provider} key ${f.sharedCredentialId}`),
  // Another person's key is an org admin's to share, one's own an agent admin's: claw-auth says which.
  "shared-key-share": {
    roles: ROLES,
    on: ["POST /agents/:slug/provider-credentials/:provider/share", "POST /settings/provider-credentials/:provider/share"],
    target: async (f) => `${"slug" in f ? handle(f) : "own"} ${f.provider} ${await listTarget(f.agentIds)}`,
    words: (f) => `share ${"slug" in f ? `the ${f.provider} key of the agent ${f.slug}` : `your own ${f.provider} key`} with ${f.agentIds.length} agent${f.agentIds.length === 1 ? "" : "s"}: ${listed(f.agentIds, f.names)}`,
  },
  "skill-edit": agentAdmin(
    "PUT /skills/:slug",
    async (f) => `${handle(f)} ${await contentTarget({ name: f.body.name, description: f.body.description, content: f.body.content, enabled: f.body.enabled })}`,
    (f) => `${Object.keys(f.body).join() === "enabled" ? `turn ${f.body.enabled ? "on" : "off"}` : "change"} the skill ${f.slug}, ${EVERYONE}`,
  ),
  "skill-files": agentAdmin("PUT /skills/:slug/files", async (f) => `${handle(f)} ${await contentTarget(f.files)}`, (f) => `replace the files of the skill ${f.slug}, ${EVERYONE}`),
  "skill-delete": agentAdmin("DELETE /skills/:slug", handle, (f) => `delete the skill ${f.slug}`),
  "skill-update-approve": agentAdmin("POST /skills/skill-update-requests/:requestId/approve", (f) => `${f.skillId} ${f.skillSlug} ${f.proposedTextKey}`, (f) => `update the skill ${f.skillSlug} for everyone`),
  "subagent-delete": agentAdmin("DELETE /subagents/:name", named, (f) => `turn off the subagent ${f.name}`),
  "subagent-share": agentAdmin("POST /subagents/:name/shares", (f) => `${named(f)} ${f.userIdOrEmail} ${f.role}`, (f, who) => `share the subagent ${f.name} with ${who(f.userIdOrEmail)} as ${f.role.toLowerCase()}`),
  "loop-command-publish": agentAdmin("POST /loop-commands/:id/publish", named, (f) => `publish the loop command /${f.name} to the organization`, (f) => f.published === true),
  "loop-command-unpublish": agentAdmin("POST /loop-commands/:id/publish", named, (f) => `take the loop command /${f.name} away from the organization`, (f) => f.published === false),
  "loop-command-delete": agentAdmin("DELETE /loop-commands/:id", named, (f) => `delete the loop command /${f.name}`),

  "org-member-add": orgAdmin("POST /organizations/:orgId/members", (f) => `${f.userIdOrEmail} ${f.role}`, (f, who) => `add ${who(f.userIdOrEmail)} to the organization as ${f.role.toLowerCase()}`),
  "org-member-add-list": orgAdmin("POST /organizations/:orgId/members/list", async (f) => `${f.role} ${await listTarget(f.people)}`, (f) => `add ${f.people.length} people to the organization as ${f.role.toLowerCase()}s: ${listed(f.people, f.names)}`),
  "org-member-role": orgAdmin("PATCH /organizations/:orgId/members/:userId", (f) => `${f.userId} ${f.role}`, (f, who) => `change the role of ${who(f.userId)} to ${f.role.toLowerCase()}`),
  "org-member-remove": orgAdmin("DELETE /organizations/:orgId/members/:userId", (f) => f.userId, (f, who) => `remove ${who(f.userId)} from the organization`),
  "agent-admin-add": orgAdmin("PUT /organizations/:orgId/members/:userId/agent-admin", (f) => f.userId, (f, who) => `make ${who(f.userId)} an agent admin`, (f) => f.agentAdmin === true),
  "agent-admin-remove": orgAdmin("PUT /organizations/:orgId/members/:userId/agent-admin", (f) => f.userId, (f, who) => `stop ${who(f.userId)} being an agent admin`, (f) => f.agentAdmin === false),
  "role-grant": orgAdmin("POST /admin/roles", (f) => `${f.userId} ${f.role}`, (f, who) => `give ${who(f.userId)} ${roleWords(f.role)}`),
  "role-revoke": orgAdmin("DELETE /admin/roles/:userId?role", (f) => `${f.userId} ${f.role}`, (f, who) => `take ${roleWords(f.role)} from ${who(f.userId)}`),
  ...twin("enable", "turn on the Digital Twin of"),
  ...twin("disable", "turn off the Digital Twin of"),
  ...twin("backfill", "start a memory backfill for"),
  "org-connection-save": orgAdmin("PUT /admin/mcp-servers/:type/global-credentials", (f) => f.type, (f) => `save the organization's shared ${f.type} connection`),
  "org-connection-remove": orgAdmin("DELETE /admin/mcp-servers/:type/global-credentials", (f) => f.type, (f) => `delete the organization's shared ${f.type} connection`),
  "mcp-connector-revoke": orgAdmin("POST /admin/mcp-servers/:type/revoke-credentials", (f) => f.type, (f) => `delete everyone's saved credentials for the connector ${f.type}`),
  "mcp-connector-edit": orgAdmin("POST /servers", (f) => f.type, (f) => `change the connector ${f.type}`),
  "mcp-connector-delete": orgAdmin("DELETE /servers/:serverId", (f) => f.type, (f) => `delete the connector ${f.type}`),
} satisfies Record<string, Change>;
export type AdminAction = keyof typeof CHANGES;

/** Why an admin's change wasn't approved with their passkey, in words. */
export const ADMIN_ACTION_FAILURES: Readonly<Record<string, string>> = {
  ...PASSKEY_SETUP_FAILURES,
  "admin-passkey-required": "This change needs your passkey. Reload the page and try again.",
  "admin-passkey-invalid": "Your passkey didn't approve this change. Try again.",
  "unknown-credential": "Your passkey didn't approve this change. Try again.",
  "user-not-verified": "Your passkey didn't approve this change. Try again.",
  "browser-session-required": "This change needs your passkey. Open Claw in your browser to make it.",
  "not-an-org-admin": "Only an org admin can do this.",
  "passkey-cancelled": "The passkey prompt was closed, so nothing was changed.",
  "passkey-failed": "Your passkey couldn't be used. Try again.",
  "passkey-prompt-open": "Finish the passkey prompt that is open first.",
  "passkeys-unsupported": "This change needs your passkey, which can't be used here. Open this page in Chrome, Safari or Edge.",
  "claw-unreachable": "Couldn't reach Claw. Try again.",
  "sign-in-again": "Sign in to Spaces again to set up your passkey, then try again.",
  "no-passkey": "Add a passkey in Settings → Devices first.",
  "challenge-unknown": "The approval ran out. Try again.",
  "signature-expired": "The approval took too long. Try again.",
  "approval-revoked": "Your passkeys were reset. Set one up and try again.",
  "last-admin": "The organization needs at least one admin.",
  "too-many-admins": "The organization can't have more admins. Remove one first.",
  "challenge-not-bound": "This changed since you opened it. Reload the page and review it again.",
  "challenge-not-yours": "This changed since you opened it. Reload the page and review it again.",
  "challenge-wrong-action": "This changed since you opened it. Reload the page and review it again.",
};

const refuse = (): never => {
  throw new HttpError(403, "challenge-wrong-action");
};

/** One admin request: `url` ends in `…/api/v1/<route>`. */
export interface AdminRequest {
  method: string;
  url: string;
  body?: unknown;
  /** What the button clicked may ask the passkey for. */
  approves?: AdminAction | readonly AdminAction[] | undefined;
  /** What the page shows that the request doesn't say: the row (its id, its handle), and `names` by id for a list. */
  shown?: object | undefined;
}

const Asked = z.object({ action: z.string(), target: z.string(), role: z.enum(ROLES), names: z.record(z.string(), z.string()).default({}) });

/** The fields of `request` when it is a call of the route `on` ("DELETE /agents/:slug", and the query field it reads after a `?`). */
function fieldsOf(on: string, request: AdminRequest): Fields | undefined {
  const [method, route = "", query] = on.split(/[ ?]/);
  const url = new URL(request.url, "https://claw.invalid");
  const wanted = route.split("/");
  const path = (url.pathname.split("/api/v1")[1] ?? "").split("/");
  if (method !== request.method.toUpperCase() || path.length !== wanted.length) return undefined;
  const ids: Fields = {};
  for (const [i, part] of wanted.entries()) {
    const value = decodeURIComponent(path[i] ?? "");
    if (part.startsWith(":")) ids[part.slice(1)] = value;
    else if (part !== value) return undefined;
  }
  if (query) ids[query] = url.searchParams.get(query);
  const body: Fields = typeof request.body === "string" ? JSON.parse(request.body) : {};
  return new Proxy({ ...request.shown, ...body, ...ids, body } as Record<string | symbol, unknown>, {
    get: (all, field) => (Object.hasOwn(all, field) && (all[field] ?? "") !== "" ? all[field] : refuse()),
  });
}

/**
 * What the passkey is asked for when claw-auth answered `answer` to `request`, and the words for it.
 * Throws when the answer asks for anything but the change this request makes.
 */
export async function adminChange(answer: unknown, request: AdminRequest): Promise<{ role: (typeof ROLES)[number]; action: string; target: string; words: string }> {
  const asked = Asked.safeParse(answer).data ?? refuse();
  const { role } = asked;
  const action = [request.approves ?? []].flat().find((a) => a === asked.action) ?? refuse();
  const change: Change = Object.hasOwn(CHANGES, action) ? CHANGES[action] : refuse();
  const f = change.on.map((on) => fieldsOf(on, request)).find(Boolean) ?? refuse();
  const target = await change.target(f);
  if (target !== asked.target || !change.roles.includes(role) || change.when?.(f) === false) refuse();
  const who: Who = (id) => {
    // claw-auth's own words: quoted, short, on one line, and only after the id that is signed.
    const name = Object.hasOwn(asked.names, id) ? asked.names[id]!.replace(/[\p{C}\p{Zl}\p{Zp}"“”\u115f\u1160\u2800\u3164\uffa0]/gu, "").slice(0, 80) : "";
    return name ? `${id} (“${name}”)` : id;
  };
  return { role, action, target, words: change.words(f, who) };
}

/** Send a request; when claw-auth asks for the admin's passkey, `approve` it and send it once more. A `body` as a function is made for each send: a device signature in it is short-lived. */
export async function sendApproved<B>(
  { body, ...request }: Omit<AdminRequest, "body"> & { body?: B | (() => Promise<B>) },
  send: (body: B | undefined, headers: Record<string, string>) => Promise<Response>,
  approve: (answer: unknown, request: AdminRequest) => Promise<string>,
): Promise<Response> {
  const made = async () => (typeof body === "function" ? (body as () => Promise<B>)() : body);
  const sent = await made();
  const res = await send(sent, {});
  if (res.status !== 403) return res;
  const answer = (await res.clone().json().catch(() => null)) as { error?: unknown } | null;
  if (answer?.error !== "admin-passkey-required") return res;
  const approval = await approve(answer, { ...request, body: sent });
  return send(await made(), { "x-claw-admin-passkey": approval });
}

/**
 * An admin's passkey prompts, one at a time. `notice` shows what is approved while a prompt is open and
 * returns how to take it away. A prompt that doesn't approve rejects with an HttpError whose reason is in ADMIN_ACTION_FAILURES.
 */
export function adminPrompts(devices: ReturnType<typeof deviceClient>, baseUrl: string, user: () => { name: string; displayName: string }, notice: (words: string) => () => void) {
  let open = false;
  /** One prompt, saying `words`. */
  const ask = async <T>(words: string, prompt: () => Promise<T>): Promise<T> => {
    // A second click must not open another.
    if (open) throw new HttpError(403, "passkey-prompt-open");
    open = true;
    const done = notice(words);
    try {
      return await prompt();
    } catch (err) {
      const reason = err instanceof HttpError ? err.reason : "";
      if (Object.hasOwn(ADMIN_ACTION_FAILURES, reason)) throw new HttpError(403, reason);
      throw new HttpError(403, err instanceof TypeError || (err instanceof HttpError && err.status >= 500) ? "claw-unreachable" : "passkey-failed");
    } finally {
      open = false;
      done();
    }
  };
  /** The approval claw-auth asked for in `answer`, for sendApproved. */
  const approve = async (answer: unknown, request: AdminRequest): Promise<string> => {
    const { role, action, target, words } = await adminChange(answer, request);
    return ask(words, async () => {
      if (role === "org-admin") return devices.adminPasskey(user(), action, target);
      forgetClawOrg(); // a workspace switch changes it
      return devices.agentAdminPasskey(user(), (await clawOrg(baseUrl)) ?? "", action, target);
    });
  };
  return { ask, approve };
}

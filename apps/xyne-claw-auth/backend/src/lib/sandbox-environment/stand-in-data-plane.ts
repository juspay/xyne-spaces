/**
 *
 * Human explanation of this file :
 *
 * TEST ONLY. The data plane as claw-auth's sandbox profile and environment calls see it, so tests can check what
 * claw-auth does without a data plane:
 *
 *   standInDataPlane -> the sandbox-profiles and sandbox-env calls as the data plane has them (plane/sandbox.rs):
 *                       keeps every profile row (the vault's sandbox_repo_configs) in its own store, a generated
 *                       environment's settings and files with it. Every call names its `actor`, who must own the
 *                       scope token, and a body takes the fields it knows and no other. An approval, a rejection, a
 *                       download, listing the org's tokens, and turning a profile on or off or resetting one need the
 *                       admin's passkey for the action and the target built from the call's own body (each challenge
 *                       once, and only in the org it was made in), and that admin in the org's `state.orgAdmins`;
 *                       asking and typing a token need the actor there. Every row and token is one Claw org's, the actor's: another org's is as if
 *                       it weren't there, but a name is taken once for all of them and the list is every org's, each
 *                       row with its org. An approval by the person who asked is refused, the same one again answers
 *                       with the row it made and drops what is still kept for its request, and a taken name is
 *                       refused; so does a change the row holds already. A git org token's box is kept for its
 *                       request (its "value" is never opened: a box here holds made-up text) until an approval or a
 *                       replacement uses it, or a rejection drops it (a rejection of a request it keeps nothing for
 *                       answers too). So is what the person who asks signed, and only exactly that is approved, with
 *                       that person as the one who asked. An ask brings its request's tokens: each is checked first,
 *                       then the ask and every box are kept together, or none of them (`state.refusedSignatures`
 *                       makes a device signature fail its check). A change of a profile is worked out against
 *                       the stored row, as the vault does (profile_edit.rs), and anything but a listed field is
 *                       refused; nothing else changes a config. `state.unreachable` makes every call fail as a
 *                       network error would; `state.loseAnswer` does what the next sandbox-env call
 *                       asks, and then fails so; `state.stopBeforeDrop` lets the vault take the next approval or
 *                       change and then fails so, before what is kept for its request is dropped (as the data plane
 *                       does when it stops, or its own store fails, between the vault's answer and drop_pending).
 *   recordingPlane   -> an approval stand-in that agrees to everything (or fails as told) and writes down each call.
 *
 * Nothing here is used outside tests.
 */
import { createHash, randomBytes } from "node:crypto";
import { canonicalJson } from "xyne-claw-shared/mcp/canonical-json";
import { DEFAULT_REPO_CONFIGS, gitScopeReposForProfile } from "xyne-claw-shared";
import { isOrgTokenBox } from "xyne-claw-shared/sandbox-env/org-tokens";
import { canonicalApproval, canonicalProfileEdit, sandboxEnvApproveTargetOf, type OrgTokenHashes, type SandboxEnvApproval, type SandboxEnvApprovalSettings, type SandboxProfileEdit } from "xyne-claw-shared/sandbox-env/passkey-actions";
import { APPROVED_RECORD_MEMBER } from "xyne-claw-shared/sandbox-env/environment-approval";
import type { AdminPasskeyProof } from "../data-plane.js";
import type { ApprovalPlane } from "./requests.js";
import { TEST_CLAW_ORG } from "./test-fixtures.js";

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

export type PlaneCall = { [Op in keyof ApprovalPlane]: { op: Op; input: Parameters<ApprovalPlane[Op]>[0] } }[keyof ApprovalPlane];

/** A stand-in for the data plane's approval that opens nothing: every call it was given, in order. `fail` makes it throw. */
export function recordingPlane(fail: { [Op in keyof ApprovalPlane]?: Error } = {}): { plane: ApprovalPlane; calls: PlaneCall[] } {
  const calls: PlaneCall[] = [];
  const record = (call: PlaneCall): void => {
    calls.push(call);
    const error = fail[call.op];
    if (error) throw error;
  };
  const plane: ApprovalPlane = {
    approve: async (input) => record({ op: "approve", input }),
    keepAsk: async (input) => record({ op: "keepAsk", input }),
    keepToken: async (input) => record({ op: "keepToken", input }),
    dropPending: async (input) => record({ op: "dropPending", input }),
    replaceToken: async (input) => {
      record({ op: "replaceToken", input });
      return { version: 2 };
    },
    editProfile: async (input) => record({ op: "editProfile", input }),
  };
  return { plane, calls };
}

type Reply = { status: number; body: Record<string, unknown> };

/** A profile row as the stand-in vault keeps it and lists it. */
export interface StandInProfile {
  clawOrg: string;
  key: string;
  config: unknown;
  enabled: boolean;
  workspaceId: string | null;
  createdByUserId: string | null;
  updatedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  environment: null | {
    requestId: string;
    /** What the approval named: its sandboxes' repositories and sites. */
    settings: Pick<SandboxEnvApprovalSettings, "repos" | "network" | "orgTokens">;
    files: Record<string, string>;
    requestedByUserId: string;
    approvedByUserId: string;
    approvedAt: string;
  };
}

/** An approved environment's row, for a test's starting store (put it there with addProfile): request `req-<key>`, one made-up file. */
export function standInEnvironment(key: string, config: Record<string, unknown>, owner: { clawOrg?: string; workspaceId: string; enabled?: boolean }): StandInProfile {
  const at = new Date(0).toISOString();
  const repos = gitScopeReposForProfile(config).map((repo) => ({ repo, access: "rw" as const }));
  return {
    clawOrg: owner.clawOrg ?? TEST_CLAW_ORG,
    key,
    config,
    enabled: owner.enabled ?? true,
    workspaceId: owner.workspaceId,
    createdByUserId: "test-only-admin",
    updatedByUserId: "test-only-admin",
    createdAt: at,
    updatedAt: at,
    environment: { requestId: `req-${key}`, settings: { repos, network: "none" }, files: { [`${key}/note.txt`]: "TEST ONLY\n" }, requestedByUserId: "user-1", approvedByUserId: "admin-1", approvedAt: at },
  };
}

const isBuiltIn = (key: string): boolean => Object.hasOwn(DEFAULT_REPO_CONFIGS, key);

/** A built-in's row that says it is switched off for its org, and nothing else. */
const isOffMark = (row: StandInProfile): boolean => isBuiltIn(row.key) && !row.environment && !row.enabled && row.workspaceId === null && Object.keys(row.config as object).length === 0;

const STORED_INVALID = "stored-record-invalid: the profile's row in the vault doesn't check";

/** The fields each call's body has, and no other (the data plane's deny_unknown_fields). */
const BODY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  "/v1/sandbox-env/approve": ["actor", "passkey", "requestId", "settings", "config", "files", "requestedBy"],
  "/v1/sandbox-env/profile-edit": ["actor", "passkey", "requestId", "key", "baseHash", "config", "requestedBy", "orgTokens"],
  "/v1/sandbox-env/ask": ["actor", "environment", "requestId", "hash", "deviceSignature", "tokens"],
  "/v1/sandbox-env/org-token": ["actor", "environment", "requestId", "org", "box", "deviceSignature"],
  "/v1/sandbox-env/reject": ["actor", "passkey", "environment", "requestId"],
  "/v1/sandbox-org-tokens/replace": ["actor", "passkey", "requestId", "org"],
  "/v1/sandbox-org-tokens/copy": ["actor", "passkey", "org"],
  "/v1/sandbox-org-tokens/list": ["actor", "passkey"],
  "/v1/sandbox-profiles/files": ["actor", "passkey", "requestId"],
  "/v1/sandbox-profiles/list": ["actor", "workspaceId"],
  "/v1/sandbox-profiles/enabled": ["actor", "passkey", "key", "enabled"],
  "/v1/sandbox-profiles/reset": ["actor", "passkey", "key"],
};

/**
 * The data plane's sandbox calls, for a test's fetch stand-in, with its own store. `passkey` makes an admin's proof
 * for one action and target, in their Claw org (TEST_CLAW_ORG unless named); each proof works once, only in that org,
 * and only for the action and target the data plane builds from the call's body.
 */
export function standInDataPlane() {
  /** Every profile row by "<claw org>:<key>", as the vault's sandbox_repo_configs keeps it (a generated environment's with `environment`). */
  const profiles = new Map<string, StandInProfile>();
  /** Each git org's token by "<claw org>:<git org>", as the vault's sandbox_org_tokens keeps it (the box, never opened). */
  const orgTokens = new Map<string, { box: string; version: number; requestedBy: string; approvedBy: string; approvedAt: string }>();
  /** Typed tokens waiting for their request: "<claw org>:<environment or ->:<request>:<git org>" → the box and who typed it. */
  const pendingTokens = new Map<string, { box: string; by: string }>();
  /** What each request's person signed: "<claw org>:<environment>:<request>" → the hash of it and who. */
  const asks = new Map<string, { hash: string; by: string }>();
  /** Each challenge given, with the org it was made in (devices.rs keeps the org and the person with it). */
  const challenges = new Map<string, { org: string; admin: string; action: string; target: string }>();
  const state = {
    unreachable: false,
    loseAnswer: false,
    stopBeforeDrop: false,
    /** Device signatures refused, as devices.rs check_sandbox refuses one that doesn't check (403 signature-wrong-key). */
    refusedSignatures: new Set<string>(),
    /** The admins of each Claw org, as user ids here (the data plane's org_admins has person ids). */
    orgAdmins: { [TEST_CLAW_ORG]: ["admin", "admin-1", "other-admin", "asker"] } as Record<string, string[]>,
  };
  const refuse = (status: number, error: string): Reply => ({ status, body: { error } });
  const now = (): string => new Date().toISOString();
  type Actor = { org: string; user: string };
  const actorOf = (body: Record<string, unknown>): Actor => body["actor"] as Actor;
  const at = (org: string, key: string): string => `${org}:${key}`;
  const addProfile = (row: StandInProfile): void => void profiles.set(at(row.clawOrg, row.key), row);
  const profileOf = (org: string, key: string): StandInProfile | undefined => profiles.get(at(org, key));

  function passkey(admin: string, action: string, target: string, org: string = TEST_CLAW_ORG): AdminPasskeyProof {
    const testOnly = (what: string) => Buffer.from(`TEST ONLY ${what}`).toString("base64url");
    const challenge = testOnly(randomBytes(8).toString("hex"));
    challenges.set(challenge, { org, admin, action, target });
    return { challenge, assertion: { id: testOnly("passkey"), clientDataJSON: testOnly("client data"), authenticatorData: testOnly("authenticator data"), signature: testOnly("signature") } };
  }

  /**
   * The passkey's check, for the action and the target built from the call's own body (the challenge is used up whether
   * it matches or not): the person and the org it was made for, as devices.rs take_challenge, then the action and
   * target; then the org's list of admins.
   */
  function passkeyRefusal(body: Record<string, unknown>, action: string, target: string): Reply | null {
    const challenge = (body["passkey"] as Partial<AdminPasskeyProof> | null | undefined)?.challenge;
    // as take_challenge's str_field: a challenge that is not a string (or is empty, or longer than 64) is a bad request
    if (typeof challenge !== "string" || challenge.length === 0 || challenge.length > 64) return refuse(400, "challenge must be a string");
    const issued = challenges.get(challenge);
    if (!issued) return refuse(403, "challenge-unknown");
    challenges.delete(challenge);
    const { org, user: admin } = actorOf(body);
    if (issued.admin !== admin || issued.org !== org) return refuse(403, "challenge-not-yours");
    if (issued.action !== action || issued.target !== target) return refuse(403, "challenge-wrong-action");
    // the org's own list, after the passkey
    return state.orgAdmins[org]?.includes(admin) ? null : refuse(403, "not-an-org-admin");
  }

  const environmentOf = (org: string, requestId: string): StandInProfile | undefined => [...profiles.values()].find((row) => row.clawOrg === org && row.environment?.requestId === requestId);

  function approveCall(body: Record<string, unknown>): Reply {
    const { actor, requestId, settings, config, files, requestedBy } = body as unknown as { actor: Actor; requestId: string } & SandboxEnvApproval;
    if (settings.requestId !== requestId) return refuse(400, "settings.requestId must be requestId");
    if (Object.keys(files).length === 0) return refuse(400, "files must name at least one file");
    const approval = { settings, config, files, requestedBy };
    const refused = passkeyRefusal(body, "sandbox-env-approve", sandboxEnvApproveTargetOf(requestId, sha256Hex(canonicalApproval(approval))));
    if (refused) return refused;
    if (actor.user === requestedBy) return refuse(403, "self-approval: the person who asked for this environment can't approve it");
    const answer = (row: StandInProfile, created: boolean): Reply => ({ status: 200, body: { created, key: row.key, requestId, profile: summary(row) } });
    const place = `${actor.org}:${settings.environment}:${requestId}:`;
    // the same request approved again: the row it already has, when the approval is the same one, and what is still kept
    // for the request goes (neither the ask nor a box is read)
    const made = environmentOf(actor.org, requestId);
    if (made) {
      const same = canonicalJson([made.key, made.config, made.environment!.files]) === canonicalJson([settings.environment, config, files]);
      if (!same) return refuse(409, "request-approved-otherwise: this request was approved with other settings, config or files");
      dropPending(place);
      return answer(made, false);
    }
    // the same without the generated files, which the person who asked had not
    const { [APPROVED_RECORD_MEMBER]: record, ...profile } = config;
    const { files: _files, ...asked } = (record ?? {}) as Record<string, unknown>;
    const notAsked = askRefusal(actor.org, settings.environment, requestId, requestedBy, canonicalJson({ settings, config: record === undefined ? profile : { ...profile, [APPROVED_RECORD_MEMBER]: asked } }));
    if (notAsked) return notAsked;
    // one name for the whole cluster, whichever org has it
    if ([...profiles.values()].some((row) => row.key === settings.environment)) return refuse(409, "profile-exists: an existing profile is never replaced; a new environment needs another name");
    const when = now();
    const brought = settings.orgTokens ?? {};
    const tokenProblem = takeTokens(actor, settings.environment, requestId, brought, requestedBy, when);
    if (tokenProblem) return tokenProblem;
    const row: StandInProfile = {
      clawOrg: actor.org,
      key: settings.environment,
      config,
      enabled: true,
      workspaceId: settings.workspaceId,
      createdByUserId: actor.user,
      updatedByUserId: actor.user,
      createdAt: when,
      updatedAt: when,
      environment: { requestId, settings: { repos: settings.repos, network: settings.network, ...(Object.keys(brought).length > 0 ? { orgTokens: brought } : {}) }, files, requestedByUserId: requestedBy, approvedByUserId: actor.user, approvedAt: when },
    };
    addProfile(row);
    stoppedBeforeDrop();
    dropPending(place);
    return answer(row, true);
  }

  /** `state.stopBeforeDrop`: the vault took it, and the call fails before what is kept for its request is dropped. */
  function stoppedBeforeDrop(): void {
    if (!state.stopBeforeDrop) return;
    state.stopBeforeDrop = false;
    throw new Error("TEST-ONLY: the data plane stopped after the vault's answer");
  }

  /** Why `what` (its canonical JSON) is not what `requestedBy` signed for this request, or null. */
  function askRefusal(org: string, environment: string, requestId: string, requestedBy: string, what: string): Reply | null {
    const ask = asks.get(`${org}:${environment}:${requestId}`);
    if (!ask) return refuse(409, "ask-missing: nobody's device signed this request; reject it and ask again");
    if (ask.by !== requestedBy) return refuse(409, "asked-by-another: the person this request names is not the one who asked for it");
    return ask.hash === sha256Hex(what) ? null : refuse(409, "ask-changed: this is not what the person who asked for it signed; reject it and ask again");
  }

  /** The actor's org's first tokens of these git orgs, typed for this request: all stored (still pending until the caller drops them), or the refusal and nothing changed. */
  function takeTokens(actor: Actor, environment: string, requestId: string, brought: OrgTokenHashes, requestedBy: string, approvedAt: string): Reply | null {
    const place = `${actor.org}:${environment}:${requestId}:`;
    for (const [org, hash] of Object.entries(brought)) {
      const pending = pendingTokens.get(`${place}${org}`);
      if (pending && pending.by !== requestedBy) return refuse(409, "org-token-typed-by-another: a token in this request wasn't typed by the person who asked");
      if (!pending) return refuse(409, `org-token-missing: no token was typed for settings.orgTokens["${org}"]; type it again`);
      if (sha256Hex(pending.box) !== hash) return refuse(409, "org-token-changed: the token typed for this request is not the one this approval names; approve it again");
      if (orgTokens.has(at(actor.org, org))) return refuse(409, `org-token-exists: settings.orgTokens["${org}"] already has a token; replace it instead`);
    }
    for (const org of Object.keys(brought)) orgTokens.set(at(actor.org, org), { box: pendingTokens.get(`${place}${org}`)!.box, version: 1, requestedBy, approvedBy: actor.user, approvedAt });
    return null;
  }

  /** sandbox-env/profile-edit (sandbox_profiles.rs profile-edit): the fields that may change, on a row as it was read. */
  function profileEditCall(body: Record<string, unknown>): Reply {
    const { actor, requestId, ...sent } = body as unknown as { actor: Actor; requestId: string } & SandboxProfileEdit;
    const { key, baseHash, config, requestedBy, orgTokens: brought = {} } = sent;
    const edit: SandboxProfileEdit = { key, baseHash, config, requestedBy, orgTokens: brought };
    const refused = passkeyRefusal(body, "sandbox-profile-edit", `${requestId}:${sha256Hex(canonicalProfileEdit(edit))}`);
    if (refused) return refused;
    if (actor.user === requestedBy) return refuse(403, "self-approval: the person who asked for this change can't approve it");
    const place = `${actor.org}:${key}:${requestId}:`;
    // taken before (edit_in_row): the row holds exactly the config this edit leads to, so nothing is written and what is
    // still kept for the request goes; the ask is not read
    const held = profileOf(actor.org, key);
    if (held && sha256Hex(canonicalJson(config)) !== baseHash && sha256Hex(canonicalJson(held.config)) === sha256Hex(canonicalJson(config))) {
      dropPending(place);
      return { status: 200, body: { key, requestId, profile: summary(held) } };
    }
    const { requestedBy: _asker, ...asked } = edit;
    const notAsked = askRefusal(actor.org, key, requestId, requestedBy, canonicalJson({ ...asked, ...(Object.keys(brought).length > 0 ? {} : { orgTokens: undefined }) }));
    if (notAsked) return notAsked;
    const row = profileOf(actor.org, key);
    if (!row) return refuse(404, "not-found");
    if (isBuiltIn(key)) return refuse(409, "built-in-profile: it changes in code");
    if (!row.environment) return refuse(409, STORED_INVALID);
    if (sha256Hex(canonicalJson(row.config)) !== baseHash) return refuse(409, "profile-changed: the profile changed since this edit was made");
    const was = row.config as Record<string, unknown>;
    const same = (a: unknown, b: unknown): boolean => canonicalJson([a ?? null]) === canonicalJson([b ?? null]);
    const changed = [...new Set([...Object.keys(was), ...Object.keys(config)])].filter((field) => !same(was[field], config[field]));
    // repoAccess: a repository's access and branches, which the vault checks against its own row (profile_edit.rs)
    const other = changed.find((field) => !["name", "description", "sessionTimeoutMs", "idleTimeoutMs", "steps", "auxRepos", "repoAccess"].includes(field));
    if (other) return refuse(400, `needs-new-environment: config.${other} can't be changed on an existing profile; ask for a new environment`);
    const [kept, next] = [was, config].map((from) => (from["auxRepos"] ?? []) as unknown[]) as [unknown[], unknown[]];
    if (kept.some((entry, index) => !same(entry, next[index]))) return refuse(400, "needs-new-environment: a repo the profile has can't be changed on an existing profile; ask for a new environment");
    if (changed.length === 0) return refuse(400, "no-change");
    const when = now();
    const tokenProblem = takeTokens(actor, key, requestId, brought, requestedBy, when);
    if (tokenProblem) return tokenProblem;
    const edited: StandInProfile = { ...row, config, updatedByUserId: actor.user, updatedAt: when };
    addProfile(edited);
    stoppedBeforeDrop();
    dropPending(place);
    return { status: 200, body: { key, requestId, profile: summary(edited) } };
  }

  function dropPending(prefix: string): number {
    asks.delete(prefix.slice(0, -1));
    const places = [...pendingTokens.keys()].filter((place) => place.startsWith(prefix));
    for (const place of places) pendingTokens.delete(place);
    return places.length;
  }

  const pendingPrefix = (body: Record<string, unknown>): string => `${actorOf(body).org}:${(body["environment"] as string | undefined) ?? "-"}:${body["requestId"] as string}:`;

  /** Who asks, types a token, drops a request's or lists the org's tokens is an admin of the org they say: checked first, before any passkey. */
  const adminRefusal = ({ org, user }: Actor): Reply | null => (state.orgAdmins[org]?.includes(user) ? null : refuse(403, "not-an-org-admin"));

  const signatureRefusal = (signature: string): Reply | null => (state.refusedSignatures.has(signature) ? refuse(403, "signature-wrong-key") : null);

  /** Why one typed token can't be kept, as sandbox-env/org-token checks it: its org, its box's shape and its device signature. */
  function tokenRefusal(token: Record<string, unknown>): Reply | null {
    for (const field of ["org", "box", "deviceSignature"]) if (typeof token[field] !== "string" || !token[field]) return refuse(400, `missing field \`${field}\``);
    if (!isOrgTokenBox(token["box"])) return refuse(400, "box must be a box made for the git gateway: v2.<kid>.<wrapped>.<iv>.<ct>");
    return signatureRefusal(token["deviceSignature"] as string);
  }

  /**
   * sandbox-env/ask: what the actor's device signed, kept for this request, with the tokens it brings (`tokens`, each
   * `{ org, box, deviceSignature }` and nothing else). Every one is checked first; then the ask and every box are kept
   * in one write, or nothing is.
   */
  function askCall(body: Record<string, unknown>): Reply {
    const { hash, deviceSignature, tokens = [] } = body;
    if (typeof deviceSignature !== "string" || !deviceSignature) return refuse(400, "missing field `deviceSignature`");
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) return refuse(400, "hash must be a SHA-256, in lowercase hex");
    if (!Array.isArray(tokens)) return refuse(400, "tokens must be a list");
    const refused = adminRefusal(actorOf(body)) ?? signatureRefusal(deviceSignature);
    if (refused) return refused;
    for (const token of tokens as unknown[]) {
      if (typeof token !== "object" || token === null || Array.isArray(token)) return refuse(400, "tokens: each must be { org, box, deviceSignature }");
      const unknown = Object.keys(token).find((field) => !["org", "box", "deviceSignature"].includes(field));
      if (unknown) return refuse(400, `unknown field \`${unknown}\``);
      const tokenRefused = tokenRefusal(token as Record<string, unknown>);
      if (tokenRefused) return tokenRefused;
    }
    const place = pendingPrefix(body);
    const by = actorOf(body).user;
    asks.set(place.slice(0, -1), { hash, by });
    for (const { org, box } of tokens as Array<{ org: string; box: string }>) pendingTokens.set(`${place}${org}`, { box, by });
    return { status: 200, body: { ok: true } };
  }

  /** sandbox-env/org-token: the box is kept for this request and org; whose device signed it is the actor. */
  function keepTokenCall(body: Record<string, unknown>): Reply {
    const refused = adminRefusal(actorOf(body)) ?? tokenRefusal(body);
    if (refused) return refused;
    pendingTokens.set(`${pendingPrefix(body)}${body["org"] as string}`, { box: body["box"] as string, by: actorOf(body).user });
    return { status: 200, body: { ok: true } };
  }

  /** sandbox-org-tokens/replace: the passkey for this request, org and the box kept for it, never by the person who typed the token. */
  function replaceTokenCall(body: Record<string, unknown>): Reply {
    const { requestId, org } = body as { requestId: string; org: string };
    const { org: clawOrg, user: admin } = actorOf(body);
    const pending = pendingTokens.get(`${clawOrg}:-:${requestId}:${org}`);
    if (!pending) return refuse(409, "org-token-missing: no token was typed for this request; type it again");
    const refused = passkeyRefusal(body, "sandbox-org-token-replace", `${requestId}:${org}:${sha256Hex(pending.box)}`);
    if (refused) return refused;
    if (pending.by === admin) return refuse(403, "self-approval: the person who asked for this token can't approve it");
    const old = orgTokens.get(at(clawOrg, org));
    if (!old) return refuse(404, "not-found");
    const version = old.version + 1;
    orgTokens.set(at(clawOrg, org), { box: pending.box, version, requestedBy: pending.by, approvedBy: admin, approvedAt: now() });
    dropPending(`${clawOrg}:-:${requestId}:`);
    return { status: 200, body: { org, version } };
  }

  /** sandbox-org-tokens/copy: one org's token as the gateway's file, with the passkey for exactly that org. */
  function copyTokenCall(body: Record<string, unknown>): Reply {
    const org = body["org"] as string;
    const refused = passkeyRefusal(body, "sandbox-org-token-copy", org);
    if (refused) return refused;
    const clawOrg = actorOf(body).org;
    const token = orgTokens.get(at(clawOrg, org));
    if (!token) return refuse(404, "not-found");
    return { status: 200, body: { org, file: `${clawOrg}.${org.replace("/", ".")}.kms`, content: JSON.stringify({ v: 2, box: token.box, sig: "TEST-ONLY.vault.signature" }), version: token.version } };
  }

  /**
   * sandbox-org-tokens/list: the actor's org's, for an admin of it only (the org's list first, as admins.rs require), with
   * their passkey for sandbox-org-tokens-list on that org; names, versions and people only.
   */
  function listTokensCall(body: Record<string, unknown>): Reply {
    if (body["passkey"] === undefined) return refuse(400, "missing field `passkey`");
    const refused = adminRefusal(actorOf(body)) ?? passkeyRefusal(body, "sandbox-org-tokens-list", actorOf(body).org);
    if (refused) return refused;
    const own = at(actorOf(body).org, "");
    const orgs = [...orgTokens].filter(([place]) => place.startsWith(own)).map(([place, { version, requestedBy, approvedBy, approvedAt }]) => ({ org: place.slice(own.length), version, requestedBy, approvedBy, approvedAt: Math.floor(new Date(approvedAt).getTime() / 1000) }));
    return { status: 200, body: { orgs } };
  }

  const fingerprint = (files: Record<string, string>): string => sha256Hex(canonicalJson(files));

  /** A row as the vault's summary lists it (sandbox_profiles.rs `summary`: flat, unix seconds); its key alone when it is neither an environment nor an off mark. */
  function summary(row: StandInProfile): Record<string, unknown> {
    const seconds = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
    const base = { clawOrg: row.clawOrg, key: row.key, generated: row.environment !== null, config: row.config, enabled: row.enabled, workspaceId: row.workspaceId, createdBy: row.createdByUserId, updatedBy: row.updatedByUserId, createdAt: seconds(row.createdAt), updatedAt: seconds(row.updatedAt) };
    if (isOffMark(row)) return base;
    if (!row.environment || isBuiltIn(row.key)) return { clawOrg: row.clawOrg, key: row.key, recordInvalid: true };
    const env = row.environment;
    return { ...base, requestId: env.requestId, requestedBy: env.requestedByUserId, approvedBy: env.approvedByUserId, approvedAt: seconds(env.approvedAt), filesFingerprint: fingerprint(env.files), settings: env.settings };
  }

  /** sandbox-profiles/list: every org's rows, each with its org, or a workspace's. */
  function profileListCall(body: Record<string, unknown>): Reply {
    const workspace = body["workspaceId"];
    return { status: 200, body: { profiles: [...profiles.values()].filter((row) => workspace === undefined || row.workspaceId === workspace).map(summary) } };
  }

  /**
   * sandbox-profiles/enabled, on or off, each with a passkey: a plain `false` for sandbox-profile-disable, anything else
   * for sandbox-profile-enable, on the key. A built-in that is on has no row: off writes its off mark, on drops it.
   */
  function profileEnableCall(body: Record<string, unknown>): Reply {
    const { key, enabled } = body as { key: string; enabled: boolean };
    if (body["passkey"] === undefined) return refuse(400, "passkey is required");
    // on the org's own list first, as the data plane (admins.rs require): a refusal there uses no challenge
    const refused = adminRefusal(actorOf(body)) ?? passkeyRefusal(body, enabled === false ? "sandbox-profile-disable" : "sandbox-profile-enable", key);
    if (refused) return refused;
    const { org, user } = actorOf(body);
    const existing = profileOf(org, key);
    const when = now();
    if (existing?.environment && !isBuiltIn(key)) addProfile({ ...existing, enabled, updatedByUserId: user, updatedAt: when });
    else if (existing && !isOffMark(existing)) return refuse(409, STORED_INVALID);
    else if (!isBuiltIn(key)) return refuse(404, "not-found");
    else if (enabled) profiles.delete(at(org, key));
    else if (!existing) addProfile({ clawOrg: org, key, config: {}, enabled, workspaceId: null, createdByUserId: user, updatedByUserId: user, createdAt: when, updatedAt: when, environment: null });
    return { status: 200, body: { key, enabled } };
  }

  /** sandbox-profiles/reset, with a passkey: a built-in's off mark dropped, and no other row. */
  function profileResetCall(body: Record<string, unknown>): Reply {
    const key = body["key"] as string;
    const refused = passkeyRefusal(body, "sandbox-profile-reset", key);
    if (refused) return refused;
    const { org } = actorOf(body);
    const existing = profileOf(org, key);
    if (!isBuiltIn(key)) return refuse(409, "not-built-in: only a built-in profile can be reset");
    if (!existing) return refuse(404, "not-found");
    if (existing.environment) return refuse(409, "generated-environment: it is switched off, never reset");
    if (!isOffMark(existing)) return refuse(409, STORED_INVALID);
    profiles.delete(at(org, key));
    return { status: 200, body: { key } };
  }

  /** sandbox-profiles/files: a generated environment's files, by its request id, with the admin's passkey for exactly that. */
  function filesCall(body: Record<string, unknown>): Reply {
    const requestId = body["requestId"] as string;
    const refused = passkeyRefusal(body, "sandbox-env-download", requestId);
    if (refused) return refused;
    const row = environmentOf(actorOf(body).org, requestId);
    return row ? { status: 200, body: { key: row.key, files: row.environment!.files, filesFingerprint: fingerprint(row.environment!.files) } } : refuse(404, "not-found");
  }

  /**
   * `scopeToken`: the x-claw-scope-token claw-auth sent. The tests mint it as TEST-ONLY-scope-token:<user>; a sandbox
   * call whose actor is not the token's owner is refused, as the data plane does.
   */
  async function handle(path: string, body: Record<string, unknown>, scopeToken?: string): Promise<Reply | null> {
    // the key a browser encrypts to: public, the same for everybody, asked with no actor
    if (path === "/v1/credentials/intake-key" && !state.unreachable) return { status: 200, body: { keyId: "test-only-intake", publicKey: "TEST-ONLY-public" } };
    const fields = BODY_FIELDS[path];
    if (!fields) return null;
    // as a network failure: the fetch stand-in throws, and claw-auth's call reports the data plane unreachable
    if (state.unreachable) throw new Error("TEST-ONLY: the data plane is unreachable");
    const unknown = Object.keys(body).find((field) => !fields.includes(field));
    if (unknown) return refuse(400, `unknown field \`${unknown}\``);
    const actor = body["actor"] as { org?: unknown; user?: unknown } | undefined;
    if (typeof actor?.org !== "string" || typeof actor.user !== "string") return refuse(400, "actor must be { org, user }");
    if (scopeToken !== `TEST-ONLY-scope-token:${actor.user}`) return refuse(403, "actor-not-token-owner");
    const reply = answerOf(path, body);
    if (state.loseAnswer && path.startsWith("/v1/sandbox-env/")) {
      state.loseAnswer = false;
      throw new Error("TEST-ONLY: the data plane's answer was lost");
    }
    return reply;
  }

  function answerOf(path: string, body: Record<string, unknown>): Reply {
    switch (path) {
      case "/v1/sandbox-env/approve":
        return approveCall(body);
      case "/v1/sandbox-env/profile-edit":
        return profileEditCall(body);
      case "/v1/sandbox-env/ask":
        return askCall(body);
      case "/v1/sandbox-env/org-token":
        return keepTokenCall(body);
      case "/v1/sandbox-env/reject":
        // an admin of the org only, with their passkey for exactly this request, as the data plane: a refusal drops nothing
        if (body["passkey"] === undefined) return refuse(400, "missing field `passkey`");
        return adminRefusal(actorOf(body)) ?? passkeyRefusal(body, "sandbox-env-reject", body["requestId"] as string) ?? { status: 200, body: { dropped: dropPending(pendingPrefix(body)) } };
      case "/v1/sandbox-org-tokens/replace":
        return replaceTokenCall(body);
      case "/v1/sandbox-org-tokens/copy":
        return copyTokenCall(body);
      case "/v1/sandbox-org-tokens/list":
        return listTokensCall(body);
      case "/v1/sandbox-profiles/files":
        return filesCall(body);
      case "/v1/sandbox-profiles/enabled":
        return profileEnableCall(body);
      case "/v1/sandbox-profiles/reset":
        return profileResetCall(body);
      default:
        return profileListCall(body);
    }
  }

  return { handle, passkey, profiles, addProfile, orgTokens, pendingTokens, asks, state };
}

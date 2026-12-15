import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type SandboxRepoConfigRequest } from "@prisma/client";
import { parse } from "yaml";
import {
  DEFAULT_REPO_CONFIGS,
  GitScopeError,
  isNoCodeTemplate,
  isSharedSandboxProfileKey,
  isTemplateOrCopy,
  rotatedTemplateNames,
  templateRuleProblem,
  type RepoConfigMap,
} from "xyne-claw-shared";
import { badRequest, conflict, notFound } from "../http.js";
import { sandboxRepoConfigRepository, sandboxRepoConfigRequestRepository } from "../../repositories/index.js";
import type { GitScopeSigningKey } from "../git-scope-signing.js";
import { parseRepoSetupConfig, templateDiskRecord } from "../sandbox-repo-configs.js";
import { BUILD_NOTE_ANNOTATION, buildNoteOf, previewBuildNoteKey, signEnvironmentBuildNote } from "./build-note.js";
import { checklistProblems } from "./checklist.js";
import { GenerationRefused, generateEnvironmentFiles, isBuilderFile, isDeployFile, type GeneratedFile, type GeneratedSet } from "./generate.js";
import type { SandboxEnvironmentPlatform } from "./platform.js";
import { builderAllowedDomains, environmentNames, parseEnvironmentSettings, profileFromSettings, resolveRepos, type EnvironmentSettings } from "./settings.js";

/**
 * A sandbox environment request, from the form to the live profile:
 *
 *   submit   → a pending row; the live table is not touched
 *   reject   → the row says rejected, with a note; nothing else changes
 *   approve  → reads the settings from the row (never from the caller), checks
 *              them again, generates the deploy files, and in one transaction
 *              marks the request approved, keeps the files on it and inserts
 *              the live profile row
 *
 * A set of files is shown (preview) or saved (approval) only if it passes the
 * security checklist (checklist.ts). After approval, verifyFiles tells whether
 * the files someone is about to apply are still the saved ones.
 *
 * The builder file carries a signed build note (build-note.ts): claw-auth's
 * git-scope key signs it at approval, for the approved repositories only. A
 * preview's note is signed with a key no gateway holds, so a preview opens
 * nothing. renewBuildNote gives an approved environment a new note before the
 * old one ends; it changes the note in the saved builder file and nothing else.
 *
 * Create only: a request for a name that is taken is refused. A change to an
 * environment is a new environment under a new name.
 */

export type RequestRow = SandboxRepoConfigRequest;

/** What this module needs from storage; the tests give it an in-memory one. */
export interface RequestStore {
  find(id: string): Promise<RequestRow | null>;
  list(status?: string): Promise<RequestRow[]>;
  create(data: { key: string; workspaceId: string; fields: Prisma.InputJsonValue; requestedByUserId: string }): Promise<RequestRow>;
  activeForKey(key: string): Promise<RequestRow | null>;
  usedProxyPorts(): Promise<number[]>;
  reject(id: string, reviewerId: string, note: string | null): Promise<boolean>;
  approve(input: Parameters<typeof sandboxRepoConfigRequestRepository.approve>[0]): Promise<boolean>;
  people(ids: string[]): Promise<Array<{ id: string; name: string; email: string }>>;
  /** Every row of the live table, any owner: its key and the template it names. */
  profiles(): Promise<Array<{ key: string; template: string | null }>>;
  /** What each template's disk holds (templateDiskRecord). */
  diskRecord(): Promise<RepoConfigMap>;
  /** Replaces the saved files of an approved request, only if the row is unchanged since `updatedAt`. False otherwise. */
  replaceFiles(input: { id: string; files: Prisma.InputJsonValue; updatedAt: Date }): Promise<boolean>;
}

export const requestStore: RequestStore = {
  ...sandboxRepoConfigRequestRepository,
  profiles: async () =>
    (await sandboxRepoConfigRepository.list()).map((row) => {
      const template = row.config && typeof row.config === "object" && !Array.isArray(row.config) ? row.config["template"] : null;
      return { key: row.key, template: typeof template === "string" ? template : null };
    }),
  diskRecord: () => templateDiskRecord(),
};

export interface Person {
  id: string;
  name: string | null;
  email: string | null;
}

export interface RequestView {
  id: string;
  name: string;
  workspaceId: string;
  status: string;
  fields: unknown;
  requestedBy: Person;
  reviewedBy: Person | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
  createdAt: Date;
  /** The first of the environment's two proxy ports: its sandboxes', the next one is its builder's. */
  proxyPort: number | null;
  filesFingerprint: string | null;
  /** The files kept with an approved request: path, checksum and size. The content comes from the files route. */
  files: Array<{ path: string; sha256: string; bytes: number }> | null;
  /** When the build note in the saved builder file stops working (ISO time); null when there is none. */
  buildNoteExpiresAt: string | null;
}

export type Preview = { ok: true; fingerprint: string; files: GeneratedFile[] } | { ok: false; problems: string[] };

function storedFiles(row: RequestRow): GeneratedFile[] | null {
  if (!Array.isArray(row.files)) return null;
  const files = row.files as unknown as GeneratedFile[];
  return files.every((file) => typeof file?.path === "string" && typeof file.content === "string" && typeof file.sha256 === "string") ? files : null;
}

/** The end of the build note in an approved request's saved builder file, or null. */
function buildNoteExpiry(row: RequestRow): string | null {
  const builder = row.status === "approved" ? storedFiles(row)?.find((file) => isBuilderFile(file.path, row.key)) : undefined;
  const note = builder ? buildNoteOf(builder.content) : null;
  return note?.ok ? new Date(note.payload.exp * 1000).toISOString() : null;
}

async function views(store: RequestStore, rows: RequestRow[]): Promise<RequestView[]> {
  const ids = [...new Set(rows.flatMap((row) => [row.requestedByUserId, ...(row.reviewedByUserId ? [row.reviewedByUserId] : [])]))];
  const people = new Map((await store.people(ids)).map((person) => [person.id, person]));
  const person = (id: string): Person => ({ id, name: people.get(id)?.name ?? null, email: people.get(id)?.email ?? null });
  return rows.map((row) => ({
    id: row.id,
    name: row.key,
    workspaceId: row.workspaceId,
    status: row.status,
    fields: row.fields,
    requestedBy: person(row.requestedByUserId),
    reviewedBy: row.reviewedByUserId ? person(row.reviewedByUserId) : null,
    reviewedAt: row.reviewedAt,
    reviewNote: row.reviewNote,
    createdAt: row.createdAt,
    proxyPort: row.proxyPort,
    filesFingerprint: row.filesFingerprint,
    files: storedFiles(row)?.map((file) => ({ path: file.path, sha256: file.sha256, bytes: Buffer.byteLength(file.content, "utf8") })) ?? null,
    buildNoteExpiresAt: buildNoteExpiry(row),
  }));
}

/**
 * Names that already stand for something in the deploy folder: an environment set up by hand, its warm pool, or
 * another folder. claw-auth cannot see that folder, and lotus and lamf are left out of the built-in list when
 * their git host is not set, so they are named here. The operator adds the private ones in reservedNames.
 */
const NAMES_IN_USE = new Set(["lotus", "lamf", "agent-workspace", "video-studio", "workflows-sandbox", "generated-environments", "sandbox-router-ws"]);

/**
 * Why a name cannot be used for a new environment, or null. A name is taken
 * once, for good, across every workspace: every object of an environment is
 * named from it, and a row under a built-in's name would stand in for that
 * built-in everywhere. So a name is refused when it is
 *  - a built-in's, or kept for the shared read-only sandbox;
 *  - on the platform's list of environments that already have a deploy folder;
 *  - an existing profile's, in any workspace;
 *  - one whose template (derived from it) is a template that holds no code, or
 *    is the template of any existing profile, or a copy of one: the new files
 *    would replace that environment's objects, and its record would become
 *    this one's;
 *  - held by a request that is waiting or was approved.
 * `exceptRequestId`: the request being approved holds its own name.
 */
export async function nameProblem(
  store: RequestStore,
  name: string,
  options: { exceptRequestId?: string; reservedNames?: readonly string[] } = {},
): Promise<string | null> {
  const template = environmentNames(name).template;
  if (Object.hasOwn(DEFAULT_REPO_CONFIGS, name)) return `"${name}" is the name of a built-in environment`;
  if (isSharedSandboxProfileKey(name)) return `"${name}" is kept for the shared read-only sandbox`;
  if (NAMES_IN_USE.has(name) || options.reservedNames?.includes(name)) return `"${name}" is the name of an environment that already has a folder in the deploy repo`;
  if (isNoCodeTemplate(template)) return `"${name}" would give its template the name of one that holds no code ("${template}")`;
  const profiles = await store.profiles();
  if (profiles.some((profile) => profile.key === name)) return `an environment named "${name}" already exists`;
  // a template with rotation copies: the runtime would hand out the existing copies' disks under the new name
  const known = [...Object.values(DEFAULT_REPO_CONFIGS).map((config) => config.template), ...rotatedTemplateNames(), ...profiles.flatMap((profile) => (profile.template ? [profile.template] : []))];
  const clash = known.find((existing) => isTemplateOrCopy(existing, template) || isTemplateOrCopy(template, existing));
  if (clash) return `"${name}" would name its template "${template}", which is the template of an existing environment ("${clash}") or a copy of it`;
  const active = await store.activeForKey(name);
  if (active && active.id !== options.exceptRequestId) {
    return active.status === "approved" ? `an environment named "${name}" was already approved` : `a request for "${name}" is already waiting for review`;
  }
  return null;
}

function settingsOrRefuse(input: unknown, platform: SandboxEnvironmentPlatform): EnvironmentSettings {
  if (!platform.lists) throw badRequest(`Sandbox environment requests are not set up on this deployment:\n${platform.listProblems.join("\n")}`);
  const parsed = parseEnvironmentSettings(input, platform.lists);
  if (!parsed.ok) throw badRequest(parsed.problems.join("\n"));
  return parsed.settings;
}

/**
 * The lowest two neighbouring ports of the platform's range that no approved environment holds, by the first of
 * them. `used` holds the first port of every approved environment; the one after it is taken too.
 */
export function nextProxyPort(range: { from: number; to: number }, used: readonly number[]): number | null {
  const taken = new Set(used.flatMap((port) => [port, port + 1]));
  for (let port = range.from; port + 1 <= range.to; port += 1) if (!taken.has(port) && !taken.has(port + 1)) return port;
  return null;
}

/** The files a request would give, generated from the saved row. Nothing is saved. */
export async function previewOf(store: RequestStore, platform: SandboxEnvironmentPlatform, row: RequestRow): Promise<Preview> {
  if (!platform.lists) return { ok: false, problems: platform.listProblems };
  const parsed = parseEnvironmentSettings(row.fields, platform.lists);
  if (!parsed.ok) return { ok: false, problems: parsed.problems };
  if (!platform.cluster) {
    return { ok: false, problems: ["The deploy files cannot be generated until the platform's cluster values are filled in:", ...platform.clusterProblems] };
  }
  try {
    // a preview's note is signed with a key no gateway holds: what is not approved opens nothing
    const set = await generate(store, platform, row, parsed.settings, previewBuildNoteKey());
    return { ok: true, fingerprint: set.fingerprint, files: set.files };
  } catch (err) {
    if (err instanceof GenerationRefused) return { ok: false, problems: err.problems };
    if (err instanceof GitScopeError) return { ok: false, problems: [err.message] };
    throw err;
  }
}

async function generate(
  store: RequestStore,
  platform: SandboxEnvironmentPlatform,
  row: RequestRow,
  settings: EnvironmentSettings,
  noteKey: GitScopeSigningKey,
  now: number = Math.floor(Date.now() / 1000),
): Promise<GeneratedSet & { proxyPort: number | null }> {
  const { lists, cluster } = platform;
  if (!lists || !cluster) throw new GenerationRefused(["the platform's values are not filled in"]);
  let proxyPort: number | null = null;
  if (builderAllowedDomains(settings, lists).length > 0) {
    proxyPort = row.proxyPort ?? nextProxyPort(cluster.proxyPorts, await store.usedProxyPorts());
    if (proxyPort === null) throw new GenerationRefused(["internet: every proxy port of the platform's range is in use"]);
  }
  // the builder Job's note: exactly this environment's repositories, read-only, for the platform's number of days
  const buildNote = signEnvironmentBuildNote({
    environment: settings.name,
    job: environmentNames(settings.name).builder,
    namespace: cluster.namespace,
    repos: resolveRepos(settings).map((repo) => repo.scopeRepo),
    now,
    days: cluster.buildNoteDays,
    key: noteKey,
  });
  const set = generateEnvironmentFiles({ settings, lists, cluster, requestId: row.id, proxyPort, buildNote });
  // every set, for a preview or an approval: one that fails a rule is not shown as approvable and is never saved
  const failed = checklistProblems({ files: set.files, fingerprint: set.fingerprint, settings, lists, cluster, proxyPort });
  if (failed.length > 0) throw new GenerationRefused(["The generated files do not pass the security checklist, so they are not offered:", ...failed]);
  return { ...set, proxyPort };
}

export async function submitRequest(store: RequestStore, platform: SandboxEnvironmentPlatform, userId: string, input: unknown): Promise<RequestView> {
  const settings = settingsOrRefuse(input, platform);
  const taken = await nameProblem(store, settings.name, platform.cluster ? { reservedNames: platform.cluster.reservedNames } : {});
  if (taken) throw conflict(taken);
  const row = await store.create({
    key: settings.name,
    workspaceId: settings.workspaceId,
    fields: settings as unknown as Prisma.InputJsonValue,
    requestedByUserId: userId,
  });
  return (await views(store, [row]))[0]!;
}

export async function listRequests(store: RequestStore, status?: string): Promise<RequestView[]> {
  return views(store, await store.list(status));
}

export async function requestDetail(
  store: RequestStore,
  platform: SandboxEnvironmentPlatform,
  id: string,
): Promise<RequestView & { preview: Preview | null }> {
  const row = await store.find(id);
  if (!row) throw notFound("Request not found");
  const [view] = await views(store, [row]);
  return { ...view!, preview: row.status === "pending" ? await previewOf(store, platform, row) : null };
}

export async function rejectRequest(store: RequestStore, reviewerId: string, id: string, note: unknown): Promise<RequestView> {
  const row = await store.find(id);
  if (!row) throw notFound("Request not found");
  if (row.status !== "pending") throw badRequest(`Request is ${row.status}, not pending`);
  if (note !== undefined && note !== null && typeof note !== "string") throw badRequest("note must be text");
  const text = typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null;
  if (!(await store.reject(id, reviewerId, text))) throw conflict("Request is no longer pending");
  return (await views(store, [(await store.find(id))!]))[0]!;
}

/**
 * Approves a request BY ID. Everything else is read from the saved row and
 * checked again: the settings, the name, the files. A request that no longer
 * passes is not approved and nothing is written.
 */
const NO_SIGNING_KEY =
  "claw-auth has no git-scope signing key (CLAW_GIT_SCOPE_PRIVATE_KEY, CLAW_GIT_SCOPE_KEY_ID), so the builder's build note cannot be signed. Nothing was written.";

/**
 * `noteKey`: claw-auth's git-scope signing key (gitScopeSigningKey()), which signs the builder's
 * build note; null refuses the approval.
 */
export async function approveRequest(
  store: RequestStore,
  platform: SandboxEnvironmentPlatform,
  reviewerId: string,
  id: string,
  noteKey: GitScopeSigningKey | null,
): Promise<RequestView> {
  const row = await store.find(id);
  if (!row) throw notFound("Request not found");
  if (row.status !== "pending") throw badRequest(`Request is ${row.status}, not pending`);
  if (!noteKey) throw badRequest(NO_SIGNING_KEY);
  const settings = settingsOrRefuse(row.fields, platform);
  if (settings.name !== row.key || settings.workspaceId !== row.workspaceId) throw badRequest("The saved request does not match its own settings");
  if (!platform.cluster) {
    throw badRequest(`The deploy files cannot be generated until the platform's cluster values are filled in:\n${platform.clusterProblems.join("\n")}`);
  }
  const taken = await nameProblem(store, settings.name, { exceptRequestId: row.id, reservedNames: platform.cluster.reservedNames });
  if (taken) throw conflict(taken);

  let set: GeneratedSet & { proxyPort: number | null };
  try {
    set = await generate(store, platform, row, settings, noteKey);
  } catch (err) {
    if (err instanceof GenerationRefused) throw badRequest(err.problems.join("\n"));
    if (err instanceof GitScopeError) throw badRequest(err.message);
    throw err;
  }
  const profile = parseRepoSetupConfig(profileFromSettings(settings));
  if (!profile.ok) throw badRequest(`The profile of this request is not valid — ${profile.error}`);
  // The template rule, with this environment's own record added as the approval will add it: the
  // profile lists every repository its disk will hold, and nothing else is on record for its template.
  try {
    const record = { ...(await store.diskRecord()), [`${settings.name} (approved request)`]: profile.config };
    const ruleProblem = templateRuleProblem(record, profile.config, settings.name);
    if (ruleProblem) throw badRequest(ruleProblem);
  } catch (err) {
    if (err instanceof GitScopeError) throw badRequest(err.message);
    throw err;
  }

  try {
    const written = await store.approve({
      id: row.id,
      reviewerId,
      proxyPort: set.proxyPort,
      files: set.files as unknown as Prisma.InputJsonValue,
      filesFingerprint: set.fingerprint,
      key: settings.name,
      workspaceId: settings.workspaceId,
      config: profile.config as unknown as Prisma.InputJsonValue,
      requestedByUserId: row.requestedByUserId,
    });
    if (!written) throw conflict("Request is no longer pending");
  } catch (err) {
    // the name or the proxy port was taken between the check and the write: nothing was written
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw conflict("The name or the proxy port was taken a moment ago; nothing was written. Approve again.");
    }
    throw err;
  }
  return (await views(store, [(await store.find(id))!]))[0]!;
}

/**
 * A new build note for an approved environment, before its note ends. The job, the namespace and
 * the repositories are the ones in the saved note, which must match the saved request; the caller
 * gives only the request's id. Only the note in the saved builder file changes (the fingerprint
 * and every other file stay as approved), so the person who applies it replaces that one file.
 * The old note keeps working until its own end: both name the same Job and the same repositories.
 */
export async function renewBuildNote(
  store: RequestStore,
  platform: SandboxEnvironmentPlatform,
  id: string,
  noteKey: GitScopeSigningKey | null,
  now: number = Math.floor(Date.now() / 1000),
): Promise<RequestView & { previousBuildNoteExpiresAt: string }> {
  const { row, files } = await approvedFiles(store, id);
  if (!noteKey) throw badRequest(NO_SIGNING_KEY);
  if (!platform.cluster) {
    throw badRequest(`The build note cannot be renewed until the platform's cluster values are filled in:\n${platform.clusterProblems.join("\n")}`);
  }
  const builder = files.find((file) => isBuilderFile(file.path, row.key));
  const saved = builder ? buildNoteOf(builder.content) : null;
  if (!builder || !saved?.ok) {
    throw badRequest("The saved builder file has no build note to renew: it was approved before builders fetched through the git gateway. Approve a new environment instead.");
  }

  // the note may only ever name what was approved: the saved note must be for this environment's
  // builder and name exactly the saved request's repositories
  const savedRepos = (() => {
    const fields = row.fields as { repos?: unknown } | null;
    if (!fields || !Array.isArray(fields.repos)) return null;
    try {
      return resolveRepos(fields as Pick<EnvironmentSettings, "repos">).map((repo) => repo.scopeRepo);
    } catch (err) {
      if (err instanceof GitScopeError) return null;
      throw err;
    }
  })();
  const { payload } = saved;
  if (
    payload.job !== environmentNames(row.key).builder ||
    payload.env !== row.key ||
    !savedRepos ||
    !isDeepStrictEqual([...payload.repos].sort(), [...new Set(savedRepos)].sort())
  ) {
    throw badRequest("The saved build note does not match the saved request, so it is not renewed.");
  }

  let token: string;
  try {
    token = signEnvironmentBuildNote({ environment: row.key, job: payload.job, namespace: payload.ns, repos: payload.repos, now, days: platform.cluster.buildNoteDays, key: noteKey });
  } catch (err) {
    if (err instanceof GitScopeError) throw badRequest(err.message);
    throw err;
  }
  // swap the note's text, and check that nothing else in the file changed
  const pieces = builder.content.split(saved.token);
  if (pieces.length !== 2) throw badRequest("The saved builder file holds its build note more than once; it is not renewed.");
  const content = pieces.join(token);
  const before = parse(builder.content) as { metadata: { annotations: Record<string, unknown> } };
  before.metadata.annotations[BUILD_NOTE_ANNOTATION] = token;
  if (!isDeepStrictEqual(parse(content), before)) throw badRequest("Renewing the note would change more than the note; it is not renewed.");

  const renewed = files.map((file) =>
    file === builder ? { path: file.path, content, sha256: createHash("sha256").update(content, "utf8").digest("hex") } : file,
  );
  if (!(await store.replaceFiles({ id: row.id, files: renewed as unknown as Prisma.InputJsonValue, updatedAt: row.updatedAt }))) {
    throw conflict("The request changed a moment ago; nothing was written. Renew again.");
  }
  const [view] = await views(store, [(await store.find(id))!]);
  return { ...view!, previousBuildNoteExpiresAt: new Date(payload.exp * 1000).toISOString() };
}

/** The files kept with an approved request. */
export async function approvedFiles(store: RequestStore, id: string): Promise<{ row: RequestRow; files: GeneratedFile[] }> {
  const row = await store.find(id);
  if (!row) throw notFound("Request not found");
  const files = row.status === "approved" ? storedFiles(row) : null;
  if (!files) throw notFound("This request has no files: only an approved request does");
  return { row, files };
}

export interface FileVerdict {
  /** The file's name, without its folder. */
  file: string;
  /** same: as saved · changed: other content · missing: not sent · unknown: sent, but not a file of the saved set */
  status: "same" | "changed" | "missing" | "unknown";
}

/**
 * Are these the files that were approved? Takes the name and SHA-256 of each
 * of this environment's files in the deploy repo (or about to be added to it)
 * and compares them with the copy saved with the approved request. Every
 * object file must be there unchanged, and no other file of this environment:
 * the screen sends every file that carries its label. The notes and the lines
 * for the proxy are not added to the deploy repo, so they may be left out.
 * This is the check on what reaches git; nothing here looks at the cluster.
 */
export async function verifyFiles(store: RequestStore, id: string, submitted: unknown): Promise<{ ok: boolean; fingerprint: string | null; files: FileVerdict[] }> {
  const { row, files } = await approvedFiles(store, id);
  const entries = Array.isArray(submitted) ? submitted : null;
  const valid = (entry: unknown): entry is { path: string; sha256: string } =>
    Boolean(entry) &&
    typeof entry === "object" &&
    typeof (entry as { path?: unknown }).path === "string" &&
    (entry as { path: string }).path.length <= 300 &&
    /^[a-fA-F0-9]{64}$/.test(String((entry as { sha256?: unknown }).sha256));
  if (!entries || entries.length === 0 || entries.length > 100 || !entries.every(valid)) {
    throw badRequest("files must be a list of { path, sha256 } with the SHA-256 of each of the environment's files");
  }
  const base = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
  const sent = new Map<string, string>();
  for (const entry of entries) {
    if (sent.has(base(entry.path))) throw badRequest(`"${base(entry.path)}" was sent twice`);
    sent.set(base(entry.path), entry.sha256.toLowerCase());
  }
  const saved = new Set(files.map((file) => base(file.path)));
  const verdicts: FileVerdict[] = [
    ...files.flatMap((file): FileVerdict[] => {
      const checksum = sent.get(base(file.path));
      if (checksum === undefined) return isDeployFile(file.path) ? [{ file: base(file.path), status: "missing" }] : [];
      return [{ file: base(file.path), status: checksum === file.sha256 ? "same" : "changed" }];
    }),
    ...[...sent.keys()].filter((file) => !saved.has(file)).map((file): FileVerdict => ({ file, status: "unknown" })),
  ];
  return { ok: verdicts.every((verdict) => verdict.status === "same"), fingerprint: row.filesFingerprint, files: verdicts };
}

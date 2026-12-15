import { Prisma, type SandboxRepoConfigRequest } from "@prisma/client";
import { DEFAULT_REPO_CONFIGS, GitScopeError } from "xyne-claw-shared";
import { badRequest, conflict, notFound } from "../http.js";
import { sandboxRepoConfigRepository, sandboxRepoConfigRequestRepository } from "../../repositories/index.js";
import { parseRepoSetupConfig } from "../sandbox-repo-configs.js";
import { GenerationRefused, generateEnvironmentFiles, type GeneratedFile, type GeneratedSet } from "./generate.js";
import type { SandboxEnvironmentPlatform } from "./platform.js";
import { allowedDomains, parseEnvironmentSettings, profileFromSettings, type EnvironmentSettings } from "./settings.js";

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
  /** The live table's keys. */
  profileKeys(): Promise<string[]>;
}

export const requestStore: RequestStore = {
  ...sandboxRepoConfigRequestRepository,
  profileKeys: async () => (await sandboxRepoConfigRepository.list()).map((row) => row.key),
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
  proxyPort: number | null;
  filesFingerprint: string | null;
  /** The files kept with an approved request: path, checksum and size. The content comes from the files route. */
  files: Array<{ path: string; sha256: string; bytes: number }> | null;
}

export type Preview = { ok: true; fingerprint: string; files: GeneratedFile[] } | { ok: false; problems: string[] };

function storedFiles(row: RequestRow): GeneratedFile[] | null {
  if (!Array.isArray(row.files)) return null;
  const files = row.files as unknown as GeneratedFile[];
  return files.every((file) => typeof file?.path === "string" && typeof file.content === "string" && typeof file.sha256 === "string") ? files : null;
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
  }));
}

/** Why a name cannot be used for a new environment, or null. `exceptRequestId`: the request being approved holds its own name. */
export async function nameProblem(store: RequestStore, name: string, exceptRequestId?: string): Promise<string | null> {
  if (Object.hasOwn(DEFAULT_REPO_CONFIGS, name)) return `"${name}" is the name of a built-in environment`;
  if ((await store.profileKeys()).includes(name)) return `an environment named "${name}" already exists`;
  const active = await store.activeForKey(name);
  if (active && active.id !== exceptRequestId) {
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

/** The lowest port of the platform's range that no approved environment holds. */
export function nextProxyPort(range: { from: number; to: number }, used: readonly number[]): number | null {
  const taken = new Set(used);
  for (let port = range.from; port <= range.to; port += 1) if (!taken.has(port)) return port;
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
    const set = await generate(store, platform, row, parsed.settings);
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
): Promise<GeneratedSet & { proxyPort: number | null }> {
  const { lists, cluster } = platform;
  if (!lists || !cluster) throw new GenerationRefused(["the platform's values are not filled in"]);
  let proxyPort: number | null = null;
  if (allowedDomains(settings, lists).length > 0) {
    proxyPort = row.proxyPort ?? nextProxyPort(cluster.proxyPorts, await store.usedProxyPorts());
    if (proxyPort === null) throw new GenerationRefused(["internet: every proxy port of the platform's range is in use"]);
  }
  return { ...generateEnvironmentFiles({ settings, lists, cluster, requestId: row.id, proxyPort }), proxyPort };
}

export async function submitRequest(store: RequestStore, platform: SandboxEnvironmentPlatform, userId: string, input: unknown): Promise<RequestView> {
  const settings = settingsOrRefuse(input, platform);
  const taken = await nameProblem(store, settings.name);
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
export async function approveRequest(store: RequestStore, platform: SandboxEnvironmentPlatform, reviewerId: string, id: string): Promise<RequestView> {
  const row = await store.find(id);
  if (!row) throw notFound("Request not found");
  if (row.status !== "pending") throw badRequest(`Request is ${row.status}, not pending`);
  const settings = settingsOrRefuse(row.fields, platform);
  if (settings.name !== row.key || settings.workspaceId !== row.workspaceId) throw badRequest("The saved request does not match its own settings");
  const taken = await nameProblem(store, settings.name, row.id);
  if (taken) throw conflict(taken);
  if (!platform.cluster) {
    throw badRequest(`The deploy files cannot be generated until the platform's cluster values are filled in:\n${platform.clusterProblems.join("\n")}`);
  }

  let set: GeneratedSet & { proxyPort: number | null };
  try {
    set = await generate(store, platform, row, settings);
  } catch (err) {
    if (err instanceof GenerationRefused) throw badRequest(err.problems.join("\n"));
    if (err instanceof GitScopeError) throw badRequest(err.message);
    throw err;
  }
  const profile = parseRepoSetupConfig(profileFromSettings(settings));
  if (!profile.ok) throw badRequest(`The profile of this request is not valid — ${profile.error}`);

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

/** The files kept with an approved request. */
export async function approvedFiles(store: RequestStore, id: string): Promise<{ row: RequestRow; files: GeneratedFile[] }> {
  const row = await store.find(id);
  if (!row) throw notFound("Request not found");
  const files = row.status === "approved" ? storedFiles(row) : null;
  if (!files) throw notFound("This request has no files: only an approved request does");
  return { row, files };
}

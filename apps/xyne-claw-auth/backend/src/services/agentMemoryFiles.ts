/**
 * Agent memory files — deterministic, file-based memory (Memory v2).
 *
 * Generic across agents: scoped by (orgId, agentSlug, userId, name). Unlike the
 * Hindsight-backed candidate memories (semantic recall), these are NAMED
 * documents fetched by key. The Digital Twin uses them for an always-loaded
 * persona (soul.md, people.md, projects.md, …) so it works well with zero tool
 * calls; any other agent can adopt the same layer by passing its own slug.
 *
 * Invariants (enforced here):
 *   - each file's content is capped at MAX_FILE_CHARS (20k) so injection can't
 *     blow the context window;
 *   - at most MAX_LOADED_FILES (3) files per (agent, user) may be loadInPrompt.
 *
 * Every file names a tenant. A user id implies one, so per-user call sites pass
 * the id alone; a shared file (`{ orgId }`) has no owner to inherit from and
 * must say which org it belongs to — see FileOwner.
 *
 * Per-user rows are unique via the DB constraint; shared uniqueness is enforced
 * here in upsert (findFirst + create/update), since Postgres treats NULLs as
 * distinct and every shared row has a NULL userId.
 */

import type { AgentMemoryFile, Prisma } from "@prisma/client";
import { DIGITAL_TWIN_SLUG, type UserMemorySubsystem } from "xyne-claw-shared";
import { prisma } from "../db.js";
import { deleteNamedTexts, storeText, TEXT_AGENT, type TextActor, type TextRows, type TextSource } from "../lib/data-plane.js";
import { createLogger, createTraceId } from "../logger.js";

const logger = createLogger("agent-memory-files", createTraceId());

/** Per-file hard cap. Keeps 3 loaded files ≤ 60k chars ≈ 15k tokens of
 *  always-on system-prompt budget. */
export const MAX_FILE_CHARS = 20_000;
/** Max files injected into the system prompt per (agent, user). */
export const MAX_LOADED_FILES = 3;

/** The Digital Twin's agent slug. */
export const TWIN_AGENT_SLUG = DIGITAL_TWIN_SLUG;

/** Valid memory-file name: what the PUT/POST file routes accept. */
export const MEMORY_FILE_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/;

/**
 * Who a memory file belongs to.
 *
 * A user id is enough by itself: a user belongs to exactly one org, so the
 * tenant travels with them and reads never have to name it. A file shared
 * across an agent's users has no owner to inherit from, and agent slugs repeat
 * across orgs by design, so that case has to state the org.
 *
 * A union rather than a nullable id on purpose — there is no way to address a
 * shared file without answering whose it is, and the compiler asks at every
 * call site instead of the question being forgotten at one of them.
 */
export type FileOwner = string | { orgId: string };

export interface AgentMemoryFileDTO {
  id: string;
  orgId: string;
  agentSlug: string;
  userId: string | null;
  name: string;
  content: string;
  loadInPrompt: boolean;
  sortOrder: number;
  updatedBy: string | null;
  updatedAt: string;
}

/** Thrown when a loadInPrompt toggle would exceed MAX_LOADED_FILES. Routes map
 *  this to a 400 with a friendly message. */
export class MaxLoadedFilesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MaxLoadedFilesError";
  }
}

/** A seed file every twin user starts with — same default structure for all,
 *  so the soul synthesizer has stable sections to compile into. `subsystems`
 *  maps approved-fact clusters → this file (used by the Phase-4 synthesizer). */
export interface DefaultFileSpec {
  name: string;
  loadInPrompt: boolean;
  sortOrder: number;
  description: string;
  subsystems: UserMemorySubsystem[];
  seed: string;
}

/** Default Digital Twin file structure. First three load into the prompt by
 *  default (the max); the rest are opt-in so the user can swap what's loaded. */
export const DEFAULT_TWIN_FILES: readonly DefaultFileSpec[] = [
  {
    name: "soul.md",
    loadInPrompt: true,
    sortOrder: 0,
    description: "Your core persona — how you sound, who you are, and when you engage. Always follow this.",
    subsystems: ["style", "context", "triage"],
    seed: [
      "# Soul",
      "",
      "_Your Digital Twin's core persona — how you sound and who you are. Compiled from the memories you approve; edit anytime._",
      "",
      "## Voice",
      "_(how you write: length, openers, sign-offs, tone, punctuation — from your approved style memories)_",
      "",
      "## Identity",
      "_(role, team, how you show up)_",
      "",
      "## Engagement",
      "_(when you respond, when you stay silent, and which conversations you prioritize — from approved triage memories)_",
    ].join("\n"),
  },
  {
    name: "people.md",
    loadInPrompt: true,
    sortOrder: 1,
    description: "Who you work with and how your tone shifts per person.",
    subsystems: ["relationships"],
    seed: "# People\n\n_Who you work with and how your tone shifts per person. Compiled from your approved relationship memories._",
  },
  {
    name: "projects.md",
    loadInPrompt: true,
    sortOrder: 2,
    description: "What you're actively working on right now.",
    subsystems: ["projects"],
    seed: "# Projects\n\n_What you're actively working on right now. Compiled from your approved project memories._",
  },
  {
    name: "playbook.md",
    loadInPrompt: false,
    sortOrder: 3,
    description: "How you work — tools, conventions, and the judgment calls you make.",
    subsystems: ["preferences", "decisions"],
    seed: "# Playbook\n\n_How you work — tools, conventions, and judgment calls. Compiled from your approved preference & decision memories._",
  },
  {
    name: "expertise.md",
    loadInPrompt: false,
    sortOrder: 4,
    description: "Domains, systems, and tools you know deeply.",
    subsystems: ["expertise"],
    seed: "# Expertise\n\n_Domains, systems, and tools you know deeply. Compiled from your approved expertise memories._",
  },
];

const DEFAULT_FILE_DESCRIPTIONS = new Map(DEFAULT_TWIN_FILES.map((f) => [f.name, f.description]));

function isUserOwned(owner: FileOwner): owner is string {
  return typeof owner === "string";
}

/** Row selector for an owner. A user id identifies its rows on its own; shared
 *  rows are identified by the org, which is why the column exists. */
function ownerWhere(owner: FileOwner): { userId: string } | { userId: null; orgId: string } {
  return isUserOwned(owner) ? { userId: owner } : { userId: null, orgId: owner.orgId };
}

/** Tenant + owner for a new row. The user lookup happens on create only — reads
 *  are keyed on the user id itself, so the hot path never pays for it. */
async function newRowScope(owner: FileOwner): Promise<{ orgId: string; userId: string | null }> {
  if (!isUserOwned(owner)) return { orgId: owner.orgId, userId: null };
  const user = await prisma.user.findUnique({ where: { id: owner }, select: { orgId: true } });
  if (!user) throw new Error(`cannot create a memory file for unknown user ${owner}`);
  return { orgId: user.orgId, userId: owner };
}

function clampContent(content: string): string {
  return (content ?? "").slice(0, MAX_FILE_CHARS);
}

function toDTO(row: AgentMemoryFile): AgentMemoryFileDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    agentSlug: row.agentSlug,
    userId: row.userId,
    name: row.name,
    content: row.content,
    loadInPrompt: row.loadInPrompt,
    sortOrder: row.sortOrder,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Seed any missing default files for (agent, user). Idempotent — existing
 *  files (even edited ones) are left untouched. Called on twin enable. */
export async function ensureDefaultFiles(agentSlug: string, userId: string): Promise<void> {
  const existing = await prisma.agentMemoryFile.findMany({
    where: { agentSlug, userId },
    select: { name: true },
  });
  const have = new Set(existing.map((e) => e.name));
  const missing = DEFAULT_TWIN_FILES.filter((d) => !have.has(d.name));
  if (missing.length === 0) return;

  await Promise.all(
    missing.map((d) =>
      upsertFile({
        agentSlug,
        owner: userId,
        name: d.name,
        content: { plain: d.seed, reason: "memory-seed" },
        updatedBy: "seed",
        loadInPrompt: d.loadInPrompt,
        sortOrder: d.sortOrder,
      }),
    ),
  );
  logger.info("[agent-memory-files] seeded defaults", { agentSlug, userId, seeded: missing.map((m) => m.name) });
}

/** An (agent, owner)'s files in display order; `extraWhere` narrows, `take` caps. */
function findOrdered(
  agentSlug: string,
  owner: FileOwner,
  extraWhere: Prisma.AgentMemoryFileWhereInput = {},
  take?: number,
) {
  return prisma.agentMemoryFile.findMany({
    where: { agentSlug, ...ownerWhere(owner), ...extraWhere },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    ...(take === undefined ? {} : { take }),
  });
}

export async function listFiles(agentSlug: string, owner: FileOwner): Promise<AgentMemoryFileDTO[]> {
  const rows = await findOrdered(agentSlug, owner);
  return rows.map(toDTO);
}

async function getFileRow(agentSlug: string, owner: FileOwner, name: string): Promise<AgentMemoryFile | null> {
  return prisma.agentMemoryFile.findFirst({
    where: { agentSlug, ...ownerWhere(owner), name },
  });
}

export async function getFile(agentSlug: string, owner: FileOwner, name: string): Promise<AgentMemoryFileDTO | null> {
  const row = await getFileRow(agentSlug, owner, name);
  return row ? toDTO(row) : null;
}

/** A file's new content: put at the data plane, a marker it already holds, or a curator's plaintext. */
export type MemoryFileContent = TextSource | { marker: string } | { curated: string };

/** The data plane's row for a file; a shared file's text is owned by its agent. */
async function textRow(row: AgentMemoryFile): Promise<TextRows["memory-file"]> {
  const { orgId, agentSlug, userId, name } = row;
  if (userId) return { orgId, agentSlug, userId, name };
  const agent = await prisma.agent.findFirst({ where: { orgId, slug: agentSlug }, select: { id: true } });
  return { orgId, agentSlug, userId: null, name, agentId: agent?.id ?? null };
}

/** Create or replace a file's content (findFirst + create/update so a shared
 *  file's NULL userId is handled uniformly). The column holds the text's marker;
 *  a plain text is clamped to MAX_FILE_CHARS. */
export async function upsertFile(args: {
  agentSlug: string;
  owner: FileOwner;
  name: string;
  content: MemoryFileContent;
  updatedBy: string;
  /** The person writing; absent, the file's own person (their text is only theirs to write) or the server. */
  actor?: TextActor | undefined;
  base?: number | undefined;
  /** Only used on create. */
  loadInPrompt?: boolean;
  sortOrder?: number;
}): Promise<AgentMemoryFileDTO> {
  const { agentSlug, owner, name, updatedBy, content } = args;
  // G4: curators (paused) hold the file's plaintext; they write again once they run at the data plane.
  if ("curated" in content) throw new Error("memory curation is paused (G4)");
  const existing = await getFileRow(agentSlug, owner, name);
  const row =
    existing ??
    (await prisma.agentMemoryFile.create({
      data: {
        ...(await newRowScope(owner)),
        agentSlug,
        name,
        content: "",
        updatedBy,
        loadInPrompt: args.loadInPrompt ?? false,
        sortOrder: args.sortOrder ?? 100,
      },
    }));
  let marker: string;
  try {
    marker =
      "marker" in content
        ? content.marker
        : (await storeText(args.actor ?? { orgId: row.orgId, userId: row.userId ?? TEXT_AGENT }, "memory-file", await textRow(row), "plain" in content ? { ...content, plain: clampContent(content.plain) } : content, { base: args.base })).marker;
  } catch (err) {
    if (!existing) await prisma.agentMemoryFile.delete({ where: { id: row.id } }).catch(() => {});
    throw err;
  }
  const updated = await prisma.agentMemoryFile.update({ where: { id: row.id }, data: { content: marker, updatedBy } });
  return toDTO(updated);
}

/** Toggle whether a file is injected into the prompt. Enforces MAX_LOADED_FILES. */
export async function setLoadInPrompt(
  agentSlug: string,
  owner: FileOwner,
  name: string,
  load: boolean,
): Promise<AgentMemoryFileDTO> {
  const row = await getFileRow(agentSlug, owner, name);
  if (!row) throw new Error("not-found");

  if (load && !row.loadInPrompt) {
    const loadedCount = await prisma.agentMemoryFile.count({
      where: { agentSlug, ...ownerWhere(owner), loadInPrompt: true },
    });
    if (loadedCount >= MAX_LOADED_FILES) {
      throw new MaxLoadedFilesError(
        `At most ${MAX_LOADED_FILES} memory files can be loaded into the prompt at once. Unload one first.`,
      );
    }
  }

  const updated = await prisma.agentMemoryFile.update({
    where: { id: row.id },
    data: { loadInPrompt: load },
  });
  return toDTO(updated);
}

export async function deleteFile(agentSlug: string, owner: FileOwner, name: string): Promise<boolean> {
  const row = await getFileRow(agentSlug, owner, name);
  if (!row) return false;
  await prisma.agentMemoryFile.delete({ where: { id: row.id } });
  await deleteNamedTexts({ orgId: row.orgId, userId: row.userId ?? TEXT_AGENT }, [row.content]);
  return true;
}

/** The files to inject into the agent's system prompt (loadInPrompt), ordered,
 *  capped at MAX_LOADED_FILES, each already ≤ MAX_FILE_CHARS. This is what claw
 *  fetches at run start. Skips empty files (nothing useful to inject). */
export async function getPromptFiles(agentSlug: string, owner: FileOwner): Promise<AgentMemoryFileDTO[]> {
  const rows = await findOrdered(agentSlug, owner, { loadInPrompt: true }, MAX_LOADED_FILES);
  return rows.map(toDTO).filter((f) => f.content.trim().length > 0);
}

/** Max files offered to claw's per-task picker (jev_memory_file_pick). */
const MAX_CANDIDATE_FILES = 8;

/**
 * Every non-empty file for (agent, user) — the pool claw's classifier picks the
 * ≤MAX_LOADED_FILES to load from, per task. Each carries its loadInPrompt flag
 * (the user's toggled set is the fallback when the classifier is unavailable)
 * and the default-file description when it is one of the seeded files.
 */
export async function getCandidatePromptFiles(
  agentSlug: string,
  owner: FileOwner,
): Promise<Array<AgentMemoryFileDTO & { description?: string }>> {
  const rows = await findOrdered(agentSlug, owner, {}, MAX_CANDIDATE_FILES * 2);
  return rows
    .map(toDTO)
    .filter((f) => f.content.trim().length > 0)
    .slice(0, MAX_CANDIDATE_FILES)
    .map((f) => {
      const description = DEFAULT_FILE_DESCRIPTIONS.get(f.name);
      return description ? { ...f, description } : f;
    });
}

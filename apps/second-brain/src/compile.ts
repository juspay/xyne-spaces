import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { runAgent, type AgentEvent } from "./agent.js";
import { deriveAll } from "./derive.js";
import { listPageFiles, scanWiki, splitFrontmatter, stripGenerated, syncPage, unsyncPage, writeIndex, type Page } from "./pages.js";
import { SCHEMA_MD } from "./schema-doc.js";
import { readFolders, syncFolder } from "./folders.js";
import { indexSource, listSourceIds, readMeta, sourceTime } from "./sources.js";
import { appendLog, ensureBrain, today, updateState, writeSchema, type SourceState } from "./store.js";
import { CONFIG } from "./config.js";
import { FOLDER_SCHEMA, PAGE_SCHEMA, SOURCE_SCHEMA, deleteDoc, listIds, searchPages, vespaDocId } from "./vespa.js";

export type CompileEvent = AgentEvent | { kind: "status"; text: string };

/** Agent tools that change a file (Claude Code names, plus Codex's file-change event). */
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "edit"]);

/**
 * The files outside wiki/ a run might damage: the source being compiled and the system files.
 * (Reading all of raw/ took ~3.5 s per thread; anything else the agent writes is caught by
 * restoreProtected below.)
 */
function snapshotProtected(root: string, sourceIds: string[]): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  // Not the .meta.yaml: set_source_summary legitimately rewrites it during the run.
  for (const rel of [...sourceIds.map((id) => `raw/${id}.md`), "index.md", "SCHEMA.md", "log.md"]) {
    const full = join(root, rel);
    if (existsSync(full)) out.set(rel, readFileSync(full));
  }
  return out;
}

/**
 * Undo agent writes outside wiki/ (raw sources, index, log, schema, state). Only paths the
 * agent itself wrote are touched, so uploads that land during a build are left alone.
 */
function restoreProtected(root: string, before: Map<string, Buffer>, touched: Set<string>, runStart: number): string[] {
  const restored: string[] = [];
  for (const abs of touched) {
    const rel = relative(root, resolve(root, abs));
    if (rel.startsWith("..") || rel === "wiki" || rel.startsWith("wiki/")) continue;
    // Source metadata is maintained by the brain tools (title, summary, identifiers), not by hand.
    if (rel.endsWith(".meta.yaml")) continue;
    const old = before.get(rel);
    const full = join(root, rel);
    if (!old && rel !== "log.md" && existsSync(full) && statSync(full).birthtimeMs < runStart) {
      // Existed before the run but is not in the snapshot: we can't restore it, only report it.
      restored.push(`${rel} (touched; not restorable)`);
      continue;
    }
    if (old) {
      if (!existsSync(full) || !readFileSync(full).equals(old)) {
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, old);
        restored.push(rel);
      }
    } else if (existsSync(full)) {
      rmSync(full, { force: true });
      restored.push(rel);
    }
  }
  return restored;
}

function snapshotPages(userId: string): Map<string, string> {
  const root = ensureBrain(userId).root;
  return new Map(listPageFiles(userId).map((rel) => [rel, readFileSync(join(root, rel), "utf8")]));
}

/** Body without its "## Contradictions" section: the part of a validated page the agent may not touch. */
function protectedCore(text: string): string {
  const fm = splitFrontmatter(text);
  if (!fm) return text;
  const d = (fm.data ?? {}) as Record<string, unknown>;
  const keep = JSON.stringify([d.docId, d.title, d.aliases, d.type, d.kind, d.oneLiner, d.status]);
  // Generated sections are the script's; only the agent's prose is protected.
  const body = stripGenerated(fm.body)
    .replace(/^## Contradictions\n[\s\S]*?(?=^## |^\[\^?\d+\]:|(?![\s\S]))/m, "")
    .trim();
  return `${keep}\n${body}`;
}

function isValidated(text: string): boolean {
  try {
    return (splitFrontmatter(text)?.data as Record<string, unknown> | undefined)?.status === "validated";
  } catch {
    return false;
  }
}

function isPerson(text: string | undefined): boolean {
  if (!text) return false;
  try {
    return (splitFrontmatter(text)?.data as Record<string, unknown> | undefined)?.kind === "person";
  } catch {
    return false;
  }
}

/** Undo edits the agent was not allowed to make to pages. Returns warnings. */
function enforcePageRules(userId: string, before: Map<string, string>): string[] {
  const root = ensureBrain(userId).root;
  const warnings: string[] = [];
  const after = snapshotPages(userId);
  // Person pages are written only by the people job (decision "people-job").
  for (const [rel, text] of after) {
    if (before.get(rel) === text) continue;
    if (isPerson(text) || isPerson(before.get(rel))) {
      const old = before.get(rel);
      if (old === undefined) rmSync(join(root, rel), { force: true });
      else writeFileSync(join(root, rel), old);
      warnings.push(`${rel}: person pages are written by the people job; the agent's change was undone (use note_person)`);
    }
  }
  for (const [rel, oldText] of before) {
    const newText = after.get(rel);
    if (newText === undefined) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), oldText);
      warnings.push(`${rel} was deleted by the agent; restored`);
    } else if (newText !== oldText && isValidated(oldText) && protectedCore(newText) !== protectedCore(oldText)) {
      writeFileSync(join(root, rel), oldText);
      warnings.push(`${rel} is validated; the agent's edits outside Contradictions/sources were reverted`);
    }
  }
  return warnings;
}

interface SourceInfo {
  sourceId: string;
  title: string;
  origin: string;
  lines: number;
  date: string;
}

function ingestPrompt(sources: SourceInfo[], related: string[], containers: string[]): string {
  const head =
    sources.length === 1
      ? [
          `Ingest the new source \`raw/${sources[0].sourceId}.md\` into the wiki.`,
          `Title: ${sources[0].title}`,
          `Origin: ${sources[0].origin}`,
          `Length: ${sources[0].lines} lines.`,
        ]
      : [
          `Ingest these ${sources.length} new sources into the wiki, in this order (oldest first, so a later one can update what an earlier one said):`,
          ...sources.map((s, i) => `${i + 1}. \`raw/${s.sourceId}.md\` (${s.date}, ${s.lines} lines): ${s.title}`),
          "",
          "Do every ingest step for each source: call set_source_summary for each one, and cite each fact with the id of the source it came from.",
          "Sources that are about the same thing usually belong on the same pages; read a page once and make all its edits together.",
          "Run check_pages once at the end over every page you touched.",
        ];
  return [
    ...head,
    `Today is ${today()}.`,
    "Follow the wiki rules in your instructions exactly (they are also in SCHEMA.md).",
    "",
    containers.length ? "Products, projects and tracks that exist (use them for partOf):" : "No products or tracks exist yet.",
    ...containers,
    "",
    related.length ? "Existing pages most related to these sources (found by search; open the ones you need):" : "No existing pages look related.",
    ...related,
  ].join("\n");
}

/** Pages a source probably touches, found before the agent starts so it needs fewer lookups. */
async function relatedPages(userId: string, queries: string[]): Promise<string[]> {
  const seen = new Map<string, string>();
  // Fewer hits per source in a batch, so the list stays short.
  const per = queries.length === 1 ? 12 : Math.max(5, Math.ceil(20 / queries.length));
  for (const q of queries) {
    try {
      for (const h of await searchPages(userId, q, per)) {
        if (!seen.has(h.docId)) seen.set(h.docId, `- ${h.docId} (${h.pageType}/${h.kind}): ${h.title} — ${h.oneLiner}`);
      }
    } catch {
      // Search is a hint only; the agent can still search itself.
    }
  }
  return [...seen.values()].slice(0, 25);
}

function containerList(userId: string): string[] {
  const { pages } = scanWiki(userId);
  return [...pages.values()]
    .filter((p) => p.type === "thing" && ["product", "project", "track"].includes(p.kind))
    .sort((a, b) => a.docId.localeCompare(b.docId))
    .map((p) => `- ${p.docId} (${p.kind}${p.partOf ? `, partOf ${p.partOf}` : ""}): ${p.title}`);
}

function fixPrompt(errors: Map<string, string[]>): string {
  const list = [...errors].map(([path, errs]) => `${path}\n${errs.map((e) => `  - ${e}`).join("\n")}`).join("\n");
  return [
    "The page validator found problems in the wiki. Fix every one of them by editing the pages listed.",
    "Do not change anything else. For a link to a missing page, either create that page from the sources or remove the link.",
    "",
    list,
  ].join("\n");
}

export interface CompileResult {
  ok: boolean;
  created: string[];
  updated: string[];
  warnings: string[];
  costUsd: number;
  error?: string;
}

/** Compile one raw source into wiki pages, validate them, and sync them to Vespa. */
export async function compileSource(
  userId: string,
  sourceId: string,
  emit: (e: CompileEvent) => void,
): Promise<CompileResult> {
  return compileSources(userId, [sourceId], emit);
}

/**
 * Compile several raw sources in one agent run (oldest first). Most threads are a few lines, and
 * a run's fixed cost (rules, searching, reading pages, checking) dominates; a batch pays it once.
 */
export async function compileSources(
  userId: string,
  sourceIds: string[],
  emit: (e: CompileEvent) => void,
): Promise<CompileResult> {
  const paths = ensureBrain(userId);
  writeSchema(userId);
  const sources: (SourceInfo & { text: string })[] = sourceIds.map((sourceId) => {
    const meta = readMeta(userId, sourceId);
    if (!meta) throw new Error(`Unknown source ${sourceId}`);
    const text = readFileSync(join(paths.raw, `${sourceId}.md`), "utf8");
    const date = sourceTime(meta).slice(0, 10);
    return { sourceId, title: meta.title, origin: meta.origin, lines: text.split("\n").length, date, text };
  });
  const label = sources.length === 1 ? sources[0].title : `${sources.length} sources: ${sources.map((s) => s.title).join(" | ")}`;
  const setState = (entry: SourceState) =>
    updateState(userId, (s) => {
      for (const id of sourceIds) s.sources[id] = entry;
    });

  setState({ status: "compiling" });

  const runStart = Date.now();
  const protectedBefore = snapshotProtected(paths.root, sourceIds);
  const pagesBefore = snapshotPages(userId);
  let costUsd = 0;
  const warnings: string[] = [];

  // Wiki pages this run's agent wrote. Other workers may be compiling at the same time, so fix
  // rounds and created/updated cover only these, never another run's half-finished pages.
  const ownPages = new Set<string>();
  const run = async (prompt: string) => {
    const touched = new Set<string>();
    // The sources being compiled and the system files never change legitimately during a run, even
    // when the agent writes through a shell (Codex) and no file event reports it.
    for (const rel of [...sourceIds.map((id) => `raw/${id}.md`), "index.md"]) touched.add(join(paths.root, rel));
    const onEvent = (e: AgentEvent) => {
      // Only writes count: a Read of another source or of a page another worker owns is not a change.
      if (e.kind === "tool" && e.filePath && WRITE_TOOLS.has(e.name)) {
        touched.add(e.filePath);
        const rel = relative(paths.root, resolve(paths.root, e.filePath));
        if (rel.startsWith("wiki/")) ownPages.add(rel);
      }
      emit(e);
    };
    const r = await runAgent({ cwd: paths.root, userId, prompt, systemPrompt: SCHEMA_MD, onEvent });
    costUsd += r.costUsd ?? 0;
    writeSchema(userId);
    for (const rel of restoreProtected(paths.root, protectedBefore, touched, runStart)) warnings.push(`agent changed ${rel}; restored`);
    warnings.push(...enforcePageRules(userId, pagesBefore));
    return r;
  };

  emit({ kind: "status", text: `Compiling ${sources.length === 1 ? `"${label}"` : label}` });
  const related = await relatedPages(
    userId,
    sources.map((s) => `${s.title}\n${s.text.slice(0, 1500)}`),
  );
  const first = await run(ingestPrompt(sources, related, containerList(userId)));
  if (!first.ok) {
    const error = first.error ?? "agent failed";
    setState({ status: "failed", error, costUsd: costUsd / sources.length });
    appendLog(userId, "ingest-failed", label, [error.slice(0, 300)]);
    return { ok: false, created: [], updated: [], warnings, costUsd, error };
  }

  const changedPaths = () => {
    const now = snapshotPages(userId);
    return new Set([...now].filter(([rel, text]) => pagesBefore.get(rel) !== text).map(([rel]) => rel));
  };
  // Without file events (Codex writes through a shell) every changed page counts as this run's.
  const isOwn = (rel: string) => ownPages.size === 0 || ownPages.has(rel);

  let scan = scanWiki(userId);
  for (let round = 1; round <= CONFIG.agent.fixRounds; round++) {
    const changed = changedPaths();
    const relevant = new Map([...scan.errors].filter(([rel]) => changed.has(rel) && isOwn(rel)));
    if (relevant.size === 0) break;
    emit({ kind: "status", text: `Fix round ${round}: ${relevant.size} page(s) need fixes` });
    const r = await run(fixPrompt(relevant));
    if (!r.ok) warnings.push(`fix round ${round} failed: ${r.error ?? ""}`.trim());
    scan = scanWiki(userId);
  }

  // Tracks / Logbook / Timeline / Led to: rebuilt from events on every page they touch.
  deriveAll(userId);
  scan = scanWiki(userId);
  const changed = changedPaths();
  const created: string[] = [];
  const updated: string[] = [];
  const synced: Page[] = [];
  for (const rel of changed) {
    const errs = scan.errors.get(rel);
    const page = [...scan.pages.values()].find((p) => p.path === rel);
    if (errs?.length || !page) {
      if (isOwn(rel)) warnings.push(`${rel} not indexed: ${(errs ?? ["could not parse"]).join("; ")}`);
      continue;
    }
    // Pages another worker or the derived sections changed are synced too, but credited to no one here.
    synced.push(page);
    if (isOwn(rel)) (pagesBefore.has(rel) ? updated : created).push(page.docId);
  }
  emit({ kind: "status", text: `Indexing ${synced.length} page(s) in Vespa` });
  for (const page of synced) await syncPage(userId, page);

  writeIndex(userId, [...scan.pages.values()].filter((p) => !scan.errors.get(p.path)?.length));
  appendLog(userId, "compile", label, [
    `created: ${created.join(", ") || "none"}`,
    `updated: ${updated.join(", ") || "none"}`,
    ...warnings.map((w) => `warning: ${w}`),
  ]);
  // Pages in a batch are shared work, so every source in it records the same pages.
  setState({
    status: "compiled",
    compiledAt: new Date().toISOString(),
    pagesCreated: created,
    pagesUpdated: updated,
    warnings,
    costUsd: costUsd / sources.length,
    ...(sources.length > 1 ? { batch: sourceIds } : {}),
  });
  return { ok: true, created, updated, warnings, costUsd };
}

/** Rebuild the Vespa copy of a user's brain from the files on disk. */
export async function reindexBrain(
  userId: string,
  emit: (e: CompileEvent) => void,
): Promise<{ pages: number; sources: number; removed: number; invalid: string[] }> {
  const paths = ensureBrain(userId);

  const folders = readFolders(userId);
  for (const f of Object.values(folders)) await syncFolder(userId, f);

  const sourceIds = listSourceIds(userId);
  for (const id of sourceIds) {
    const m = readMeta(userId, id);
    if (!m) continue;
    emit({ kind: "status", text: `Indexing source ${id}` });
    await indexSource(userId, m, readFileSync(join(paths.raw, `${id}.md`), "utf8"));
  }
  deriveAll(userId);
  const scan = scanWiki(userId);
  const valid = [...scan.pages.values()].filter((p) => !scan.errors.get(p.path)?.length);
  for (const page of valid) {
    emit({ kind: "status", text: `Indexing page ${page.docId}` });
    await syncPage(userId, page);
  }
  let removed = 0;
  const validIds = new Set(valid.map((p) => p.docId));
  for (const id of await listIds(PAGE_SCHEMA, userId)) {
    if (!validIds.has(id)) {
      await unsyncPage(userId, id);
      removed++;
    }
  }
  for (const id of await listIds(FOLDER_SCHEMA, userId)) {
    if (!folders[id]) {
      await deleteDoc(FOLDER_SCHEMA, vespaDocId(userId, id));
      removed++;
    }
  }
  const srcSet = new Set(sourceIds);
  for (const id of await listIds(SOURCE_SCHEMA, userId)) {
    if (!srcSet.has(id)) {
      await deleteDoc(SOURCE_SCHEMA, vespaDocId(userId, id));
      removed++;
    }
  }
  writeIndex(userId, valid);
  const invalid = [...scan.errors].map(([rel, errs]) => `${rel}: ${errs.join("; ")}`);
  appendLog(userId, "reindex", `${valid.length} pages, ${sourceIds.length} sources`, invalid.map((i) => `invalid: ${i}`));
  return { pages: valid.length, sources: sourceIds.length, removed, invalid };
}


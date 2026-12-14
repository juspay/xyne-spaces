// Reconcile: look at the whole partOf tree and PROPOSE restructuring — split a track that has
// grown into its own product, merge two pages about the same thing. Nothing is applied until the
// owner approves it (design decision "hierarchy-and-reconcile").
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { runAgent, type AgentEvent } from "./agent.js";
import { deriveAll, descendants } from "./derive.js";
import { commitBrain } from "./git.js";
import { scanWiki, splitFrontmatter, syncPage, unsyncPage, writeIndex, type Page } from "./pages.js";
import { SCHEMA_MD } from "./schema-doc.js";
import { appendLog, ensureBrain, today } from "./store.js";
import { normalizeName } from "./vespa.js";

/** A track with at least this much of its own activity (events + tickets in its subtree) may be its own product. */
export const SPLIT_MIN_ACTIVITY = 25;

export type ProposalKind = "split" | "merge" | "adopt";
export type ProposalStatus = "pending" | "approved" | "rejected" | "applied" | "failed";

export interface Proposal {
  id: string;
  kind: ProposalKind;
  /** split: [track, its current parent]; merge: [keep, remove]; adopt: [page, new parent] */
  targets: string[];
  titles: string[];
  reason: string;
  stats: Record<string, number>;
  status: ProposalStatus;
  createdAt: string;
  decidedAt?: string;
  error?: string;
}

const file = (userId: string) => join(ensureBrain(userId).root, ".brain", "proposals.json");

export function readProposals(userId: string): Proposal[] {
  const f = file(userId);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Proposal[]) : [];
}

function writeProposals(userId: string, list: Proposal[]): void {
  const f = file(userId);
  writeFileSync(`${f}.tmp`, JSON.stringify(list, null, 2));
  renameSync(`${f}.tmp`, f);
}

export function setProposalStatus(userId: string, id: string, status: ProposalStatus, error?: string): Proposal {
  const list = readProposals(userId);
  const p = list.find((x) => x.id === id);
  if (!p) throw new Error(`No proposal ${id}`);
  p.status = status;
  p.decidedAt = new Date().toISOString();
  if (error) p.error = error;
  writeProposals(userId, list);
  return p;
}

const names = (p: Page) => new Set([p.title, ...p.aliases, p.docId.replace(/-/g, " ")].map(normalizeName).filter(Boolean));

/** How much happens under a thing: events affecting its subtree plus tickets in it. */
function activity(page: Page, pages: Map<string, Page>): { events: number; tickets: number; children: number } {
  const sub = descendants(page.docId, pages);
  const ids = new Set([page.docId, ...sub.map((d) => d.docId)]);
  const events = [...pages.values()].filter((e) => e.type === "event" && e.affects.some((a) => ids.has(a))).length;
  return { events, tickets: sub.filter((d) => d.kind === "ticket").length, children: sub.filter((d) => d.kind === "track").length };
}

/** Script-only analysis: find split and merge candidates and add new ones as pending proposals. */
export function analyze(userId: string): Proposal[] {
  const { pages } = scanWiki(userId);
  const existing = readProposals(userId);
  const key = (k: ProposalKind, t: string[]) => `${k}:${(k === "merge" ? [...t].sort() : t).join("|")}`;
  const known = new Set(existing.map((p) => key(p.kind, p.targets)));
  const added: Proposal[] = [];
  const add = (p: Omit<Proposal, "id" | "status" | "createdAt">) => {
    if (known.has(key(p.kind, p.targets))) return;
    known.add(key(p.kind, p.targets));
    added.push({ ...p, id: `p_${randomUUID().slice(0, 8)}`, status: "pending", createdAt: new Date().toISOString() });
  };

  const things = [...pages.values()].filter((p) => p.type === "thing");
  const busy = new Map(
    things
      // A track named after its own parent (xyne-spaces-search under xyne-spaces) is a feature of it, however busy;
      // only a track named as something else (xyne-claw under xyne-spaces) may have grown into its own product.
      .filter((t) => t.kind === "track" && t.partOf && !t.docId.startsWith(`${t.partOf}-`))
      .map((t) => [t.docId, activity(t, pages)] as const)
      .filter(([, a]) => a.events + a.tickets >= SPLIT_MIN_ACTIVITY),
  );
  // Only the highest busy track in a branch: a sub-track's activity is already its parent's.
  const ancestorBusy = (t: Page) => {
    for (let cur = pages.get(t.partOf); cur; cur = cur.partOf ? pages.get(cur.partOf) : undefined) if (busy.has(cur.docId)) return true;
    return false;
  };
  for (const t of things) {
    const a = busy.get(t.docId);
    if (a && !ancestorBusy(t)) {
      const parent = pages.get(t.partOf);
      add({
        kind: "split",
        targets: [t.docId, t.partOf],
        titles: [t.title, parent?.title ?? t.partOf],
        reason: `"${t.title}" has ${a.events} events and ${a.tickets} tickets of its own${a.children ? ` and ${a.children} sub-tracks` : ""} — it may have grown into its own product, separate from "${parent?.title ?? t.partOf}".`,
        stats: a,
      });
    }
  }
  // Adopt: a parentless page about a product's own work, referenced only from that product's tree.
  const rootOf = (p: Page): Page => {
    let cur = p;
    for (let i = 0; i < 50 && cur.partOf && pages.get(cur.partOf); i++) cur = pages.get(cur.partOf)!;
    return cur;
  };
  const INDEPENDENT = new Set(["product", "project", "person", "tool", "document", "company", "customer", "team", "ticket"]);
  for (const t of things) {
    if (t.partOf || INDEPENDENT.has(t.kind)) continue;
    const from = [...pages.values()].filter(
      (x) => x.docId !== t.docId && (Object.values(x.links).includes(t.docId) || x.affects.includes(t.docId)),
    );
    const roots = new Map<string, number>();
    for (const x of from) {
      const r = rootOf(x);
      if (r.type === "thing" && (r.kind === "product" || r.kind === "project")) roots.set(r.docId, (roots.get(r.docId) ?? 0) + 1);
    }
    const best = [...roots.entries()].sort((a, b) => b[1] - a[1])[0];
    // Enough signal: two references from one product's tree, or the product page itself links it.
    const linkedByRoot = best ? from.some((x) => x.docId === best[0]) : false;
    if (!best || roots.size > 1 || (best[1] < 2 && !linkedByRoot)) continue;
    const parent = pages.get(best[0])!;
    add({
      kind: "adopt",
      targets: [t.docId, parent.docId],
      titles: [t.title, parent.title],
      reason: `"${t.title}" (${t.kind}) has no parent, and the ${best[1]} pages that point at it all belong to "${parent.title}" — it is likely part of that ${parent.kind}.`,
      stats: { references: best[1] },
    });
  }

  for (let i = 0; i < things.length; i++) {
    for (let j = i + 1; j < things.length; j++) {
      const a = things[i]!;
      const b = things[j]!;
      if (a.kind !== b.kind || a.kind === "person") continue;
      const shared = [...names(a)].filter((n) => names(b).has(n));
      if (!shared.length) continue;
      // Keep the one more pages point at (links, partOf, affects); remove the other.
      const refs = (p: Page) =>
        [...pages.values()].filter((x) => Object.values(x.links).includes(p.docId) || x.partOf === p.docId || x.affects.includes(p.docId)).length;
      const [keep, remove] = refs(a) >= refs(b) ? [a, b] : [b, a];
      add({
        kind: "merge",
        targets: [keep.docId, remove.docId],
        titles: [keep.title, remove.title],
        reason: `"${keep.title}" and "${remove.title}" are both ${a.kind} pages and share the name "${shared[0]}" — likely the same thing.`,
        stats: { keepRefs: refs(keep), removeRefs: refs(remove) },
      });
    }
  }
  if (added.length) writeProposals(userId, [...existing, ...added]);
  return added;
}

function editFrontmatter(root: string, page: Page, fn: (d: Record<string, unknown>) => void): void {
  const path = join(root, page.path);
  const text = readFileSync(path, "utf8");
  const fm = splitFrontmatter(text);
  if (!fm) return;
  const data = fm.data as Record<string, unknown>;
  fn(data);
  writeFileSync(path, `---\n${YAML.stringify(data).trimEnd()}\n---\n${fm.body}`);
}

const replaceId = (v: unknown, from: string, to: string): unknown =>
  Array.isArray(v) ? [...new Set(v.map((x) => (x === from ? to : x)))] : v === from ? to : v;

/** Repoint every reference to `from` (links, partOf, affects, causedBy, supersedes, owner) to `to`. */
function repoint(root: string, pages: Map<string, Page>, from: string, to: string, toTitle: string): number {
  let n = 0;
  for (const p of pages.values()) {
    if (p.docId === from) continue;
    const path = join(root, p.path);
    let text = readFileSync(path, "utf8");
    const before = text;
    text = text.replace(new RegExp(`\\[\\[${from}\\|[^\\]]*\\]\\]`, "g"), `[[${to}|${toTitle.replace(/[|\]]/g, " ")}]]`);
    if (text !== before) writeFileSync(path, text);
    const refs = [p.partOf, p.owner, ...p.affects, ...p.causedBy, ...p.supersedes];
    if (refs.includes(from)) {
      editFrontmatter(root, p, (d) => {
        for (const k of ["partOf", "owner", "affects", "causedBy", "supersedes"]) if (d[k] !== undefined) d[k] = replaceId(d[k], from, to);
      });
    }
    if (text !== before || refs.includes(from)) n++;
  }
  return n;
}

/** A dated restructuring event, written by the script (no LLM, no source to cite). */
function writeRestructureEvent(
  root: string,
  docId: string,
  title: string,
  oneLiner: string,
  affects: string[],
  body: string,
  links: [string, string][],
): void {
  const fm = {
    docId,
    title,
    type: "event",
    kind: "restructure",
    // Page titles can be long; the validator allows at most 40 words in a oneLiner.
    oneLiner: oneLiner.split(/\s+/).length > 40 ? `${oneLiner.split(/\s+/).slice(0, 38).join(" ")} …` : oneLiner,
    date: today(),
    affects,
    status: "draft",
    updatedAt: today(),
  };
  const defs = links.map(([id, t], i) => `[${i + 1}]: [[${id}|${t.replace(/[|\]]/g, " ")}]]`).join("\n");
  writeFileSync(join(root, "wiki", "event", `${docId}.md`), `---\n${YAML.stringify(fm).trimEnd()}\n---\n# ${title}\n\n${body}\n\n${defs}\n`);
}

export interface ApplyResult {
  ok: boolean;
  changed: string[];
  removed: string[];
  error?: string;
}

/**
 * Pages whose file changed since `before`. Every Vespa feed re-embeds the page (about a second
 * each on CPU), so a restructure re-feeds only what it touched, not the whole wiki.
 */
function changedPages(before: Map<string, Page>, after: Page[]): Page[] {
  return after.filter((p) => before.get(p.docId)?.contentHash !== p.contentHash);
}

/** Apply an approved proposal: the script repoints references, the agent rewrites the prose. */
export async function applyProposal(
  userId: string,
  id: string,
  emit: (e: AgentEvent | { kind: "status"; text: string }) => void,
): Promise<ApplyResult> {
  const paths = ensureBrain(userId);
  const proposal = readProposals(userId).find((p) => p.id === id);
  if (!proposal) throw new Error(`No proposal ${id}`);
  if (proposal.status !== "approved") throw new Error(`Proposal ${id} is ${proposal.status}, not approved`);
  const { pages } = scanWiki(userId);
  const removed: string[] = [];
  let prompt = "";

  if (proposal.kind === "adopt") {
    // Only a field changes; no prose to rewrite, so no agent run.
    const [childId, parentId] = proposal.targets as [string, string];
    const child = pages.get(childId);
    if (!child || !pages.get(parentId)) return { ok: false, changed: [], removed: [], error: "a page in this proposal no longer exists" };
    editFrontmatter(paths.root, child, (d) => {
      d.partOf = parentId;
    });
    deriveAll(userId);
    const after = scanWiki(userId);
    const valid = [...after.pages.values()].filter((p) => !after.errors.get(p.path)?.length);
    for (const p of changedPages(pages, valid)) await syncPage(userId, p);
    writeIndex(userId, valid);
    appendLog(userId, "reconcile", `adopt: ${proposal.titles.join(" → ")}`, [proposal.reason]);
    commitBrain(userId, `reconcile adopt: ${proposal.titles.join(" → ")}`);
    return { ok: true, changed: [childId], removed: [] };
  }

  if (proposal.kind === "merge") {
    const [keepId, removeId] = proposal.targets as [string, string];
    const keep = pages.get(keepId);
    const gone = pages.get(removeId);
    if (!keep || !gone) return { ok: false, changed: [], removed: [], error: "a page in this proposal no longer exists" };
    emit({ kind: "status", text: `Merging "${gone.title}" into "${keep.title}"` });
    const n = repoint(paths.root, pages, removeId, keepId, keep.title);
    editFrontmatter(paths.root, keep, (d) => {
      const aliases = new Set([...(Array.isArray(d.aliases) ? d.aliases : []), gone.title, ...gone.aliases].map(String));
      aliases.delete(String(d.title));
      d.aliases = [...aliases];
    });
    prompt = [
      `Merge the page \`${gone.path}\` into \`${keep.path}\`: they describe the same ${keep.kind}.`,
      `Rewrite ${keep.path} so it keeps every fact and footnote from both pages (renumber footnotes and links as needed), then delete ${gone.path}.`,
      `${n} other page(s) already point at ${keepId}. Do not edit any other page. Today is ${today()}.`,
    ].join("\n");
    removed.push(removeId);
    writeRestructureEvent(
      paths.root,
      `${today()}-merged-${removeId}-into-${keepId}`.slice(0, 100),
      `Merged "${gone.title}" into "${keep.title}"`,
      `Two pages about the same ${keep.kind} were merged after review: "${gone.title}" now lives in "${keep.title}".`,
      [keepId],
      `On ${today()} the page "${gone.title}" was merged into [${keep.title}][1] after the owner approved reconcile proposal ${proposal.id}. ${proposal.reason}`,
      [[keepId, keep.title]],
    );
  } else {
    const [trackId, parentId] = proposal.targets as [string, string];
    const track = pages.get(trackId);
    const parent = pages.get(parentId);
    if (!track) return { ok: false, changed: [], removed: [], error: "the track no longer exists" };
    emit({ kind: "status", text: `Splitting "${track.title}" out of "${parent?.title ?? parentId}" as its own product` });
    editFrontmatter(paths.root, track, (d) => {
      d.kind = "product";
      delete d.partOf;
    });
    prompt = [
      `"${track.title}" (\`${track.path}\`) has been split out of "${parent?.title ?? parentId}" and is now its own product (kind: product, no partOf).`,
      `1. Rewrite ${track.path} as a product summary: what it is and where it stands, as of today, at most 400 words, footnoted from the existing footnotes.`,
      parent ? `2. Rewrite the summary prose of ${parent.path} so it no longer describes ${track.title} as part of it (one sentence saying it was split out is fine). Keep it at most 400 words.` : "",
      `Do not edit any other page. Today is ${today()}.`,
    ]
      .filter(Boolean)
      .join("\n");
    writeRestructureEvent(
      paths.root,
      `${today()}-split-${trackId}-out-of-${parentId}`.slice(0, 100),
      `${track.title} split out of ${parent?.title ?? parentId}`,
      `After review, ${track.title} became its own product instead of a track of ${parent?.title ?? parentId}; its tracks and tickets moved with it.`,
      parent ? [trackId, parentId] : [trackId],
      `On ${today()} [${track.title}][1] was split out of ${parent ? `[${parent.title}][2]` : parentId} and became its own product, after the owner approved reconcile proposal ${proposal.id}. ${proposal.reason}`,
      parent ? [[trackId, track.title], [parentId, parent.title]] : [[trackId, track.title]],
    );
  }

  const r = await runAgent({ cwd: paths.root, userId, prompt, systemPrompt: SCHEMA_MD, onEvent: emit });
  if (!r.ok) return { ok: false, changed: [], removed: [], error: r.error };
  // The agent is asked to delete the merged page; make sure it is gone.
  for (const docId of removed) {
    const p = pages.get(docId);
    if (p) rmSync(join(paths.root, p.path), { force: true });
  }

  deriveAll(userId);
  const after = scanWiki(userId);
  const valid = [...after.pages.values()].filter((p) => !after.errors.get(p.path)?.length);
  const changed = changedPages(pages, valid);
  for (const p of changed) await syncPage(userId, p);
  for (const docId of removed) await unsyncPage(userId, docId);
  writeIndex(userId, valid);
  appendLog(userId, "reconcile", `${proposal.kind}: ${proposal.titles.join(" / ")}`, [proposal.reason]);
  commitBrain(userId, `reconcile ${proposal.kind}: ${proposal.titles.join(" / ")}`);
  return { ok: true, changed: changed.map((p) => p.docId), removed };
}

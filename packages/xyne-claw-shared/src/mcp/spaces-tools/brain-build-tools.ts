/**
 * Building the second brain (brain-ingest-flow.md, step D): the `brain-builder` agent's write tools.
 * They run as the person who clicked "Build all", and write only into that person's own private Brain
 * (the backend refuses anything else), so they need no approval card (the adapter's `selfScopedWrites`).
 *
 *   spaces-brain-start-build   claim what's waiting in the person's inbox (one build per brain)
 *   spaces-brain-add-call      read a call as the person and save it as a source of their brain
 *   spaces-brain-write-page    check a page with the brain's rules, then save it
 *   spaces-brain-check-pages   check how the pages point at each other before finishing
 *   spaces-brain-item-done     mark one item of the batch built (or failed), for the card's progress
 *   spaces-brain-finish-build  mark the build done (or failed: its items wait for the next build)
 *
 * Text goes to the backend as sealed fields and is stored as Knowledge Base files the backend never
 * opens; the file worker indexes them into the brain's search schemas.
 */
import { BUILD_FAILURE_REASONS, buildCallSource, callSourceFileName, pageDigest, pageFieldsOf, parsePage, SLUG_RE, type CallPart } from "@xyne/brain-core";
import { spacesFetch } from "../xyne-spaces-client.js";
import { errMsg } from "../errors.js";
import { brainFetch, brainFile, fileText, pageRef } from "./brain-tools.js";
import { brainPeopleTaskTools, sealedNamesOf } from "./brain-people-task-tools.js";
import type { ToolDef } from "./xyne-spaces-tools.js";

type ToolResult = Awaited<ReturnType<ToolDef["handler"]>>;
const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const err = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const strArg = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** A call source is returned whole to the agent up to this many characters (tool results are capped). */
const CALL_TEXT_LIMIT = 90_000;

const REASON_PROPERTY = {
  type: "string",
  enum: [...BUILD_FAILURE_REASONS],
  description:
    "Why it failed, when ok is false: empty (nothing in it to build from), unreadable (the source could not be read), pages-refused (its pages could not be saved), out-of-time, other. Put any detail in your final report, not here.",
};
/** The reason to send with a failure ("other" when none of the list was given); nothing with a success. */
const reasonOf = (done: boolean, value: unknown): { reason?: string } =>
  done ? {} : { reason: BUILD_FAILURE_REASONS.find((reason) => reason === value) ?? "other" };

interface ClaimItem {
  id: string;
  kind: "file" | "call";
  sourceId: string | null;
  callId: string | null;
}

export const spacesBrainStartBuild: ToolDef = {
  name: "spaces-brain-start-build",
  description: [
    "Start a build batch of the user's second brain: claims up to 6 sources waiting in their brain's inbox (oldest first) and lists them, with the batch's runId.",
    "Call it first. Then: add each call with spaces-brain-add-call, read each file source with spaces-brain-read-source, write pages with spaces-brain-write-page, and end the batch with spaces-brain-finish-build.",
    "Call it once per run: one run builds one batch. Sources still waiting after it are built by the person's next Build all.",
  ].join("\n"),
  inputSchema: { type: "object", properties: {} },
  userOnly: true,
  async handler() {
    try {
      const res = await brainFetch<{
        busy: boolean;
        runId?: string;
        items?: ClaimItem[];
        ownerName?: string;
        today?: string;
        containers?: Array<{ page: string; slug: string | null; kind: string; partOf: string | null }>;
      }>("/build/claim", {});
      if (res.busy) return ok("Already building: another build of this brain is running. Stop here.");
      const items = res.items ?? [];
      if (!items.length) return ok(`runId: ${res.runId}\nNothing is waiting in the brain's inbox. Call spaces-brain-finish-build with this runId and ok: true.`);

      const calls = items.filter((i) => i.kind === "call");
      const files = items.filter((i) => i.kind === "file");
      // The backend knows pages by id: their names arrive sealed for this tool.
      const nameOf = new Map((res.containers ?? []).map((c) => [c.page, c.slug || c.page]));
      const containers = (res.containers ?? [])
        .map((c) => ({ slug: nameOf.get(c.page)!, kind: c.kind, partOf: c.partOf && nameOf.get(c.partOf) }))
        .sort((a, b) => a.slug.localeCompare(b.slug));
      return ok(
        [
          `runId: ${res.runId}`,
          ...(res.today ? [`Today is ${res.today}.`] : []),
          ...(res.ownerName
            ? [`This brain belongs to ${res.ownerName}. They were in every call; record their decisions and tasks under that name.`]
            : []),
          "",
          `${items.length} item(s) to build, oldest first (so a later one can update what an earlier one said):`,
          ...calls.map((i) => `- item ${i.id}: call ${i.callId}: add it with spaces-brain-add-call`),
          ...files.map((i) => `- item ${i.id}: file source ${i.sourceId}: read it with spaces-brain-read-source`),
          "",
          containers.length ? "Products, projects and tracks that exist (use them for partOf):" : "No products or tracks exist yet.",
          ...containers.map((c) => `- ${c.slug} (${c.kind}${c.partOf ? `, part of ${c.partOf}` : ""})`),
          "",
          "Split each source into topics first, and plan each fact (add / update / supersede / skip) before you edit a page.",
          "After each item, mark it with spaces-brain-item-done (its item id). When every page is written and checked, call spaces-brain-finish-build with this runId.",
        ].join("\n"),
      );
    } catch (e) {
      return err(`Could not start the build: ${errMsg(e)}`);
    }
  },
};

interface ClawCallAnswer {
  call: {
    externalId: string;
    title: string | null;
    aiSummary: string | null;
    hasTranscript: boolean;
    createdByUserId: string;
    channelId: string | null;
    startedAt: string;
    lastActivityAt: string;
  };
  users: Array<{ id: string; name: string }>;
}

export const spacesBrainAddCall: ToolDef = {
  name: "spaces-brain-add-call",
  description: [
    "Add a call the user was in to their second brain: reads its AI summary and transcript as the user, saves them as one source of the brain, and returns the source's text with its sourceId.",
    "Cite facts from it in page footnotes as `[^n]: <sourceId> · <date>`.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: { callId: { type: "string", description: "The call's id, as spaces-brain-start-build lists it." } },
    required: ["callId"],
  },
  userOnly: true,
  async handler(args) {
    const callId = strArg(args["callId"]);
    if (!callId) return err("spaces-brain-add-call needs a callId.");
    try {
      const got = (await spacesFetch(`/api/calls/claw/${encodeURIComponent(callId)}`, undefined, undefined, { sessionFallback: false })) as ClawCallAnswer;
      const call = got.call;
      const transcript = call.hasTranscript
        ? ((await spacesFetch(`/api/calls/claw/${encodeURIComponent(call.externalId)}/download-transcript`, undefined, undefined, {
            sessionFallback: false,
          })) as { transcript: string }).transcript
        : "";
      if (!transcript && !call.aiSummary) return ok(`Call ${callId} has no summary or transcript yet: nothing to add. Leave it out of this build.`);
      const minutes = Math.max(0, Math.round((Date.parse(call.lastActivityAt) - Date.parse(call.startedAt)) / 60_000));
      const part: CallPart = {
        callId: call.externalId,
        title: call.title ?? "",
        startedAt: new Date(call.startedAt).toISOString(),
        minutes,
        createdByName: got.users.find((u) => u.id === call.createdByUserId)?.name ?? "",
        summary: call.aiSummary ?? "",
        transcript,
      };
      const source = buildCallSource(part, "");
      const saved = await brainFetch<{ sourceId: string; created: boolean }>("/source/call", {
        callId: call.externalId,
        fileName: callSourceFileName(part),
        file: fileText(source.text),
      });
      const text = source.text.length > CALL_TEXT_LIMIT ? `${source.text.slice(0, CALL_TEXT_LIMIT)}\n… (cut here: the rest is in spaces-brain-read-source ${saved.sourceId})` : source.text;
      return ok(`sourceId: ${saved.sourceId}${saved.created ? "" : " (already in the brain)"}\ntitle: ${source.title}\n\n${text}`);
    } catch (e) {
      return err(`Could not add call ${callId}: ${errMsg(e)}`);
    }
  },
};

/** Slugs a page points at: its links, affects, causedBy, supersedes and partOf. */
function targetsOf(page: NonNullable<ReturnType<typeof parsePage>["page"]>): string[] {
  return [...new Set([...Object.values(page.links), ...page.affects, ...page.causedBy, ...page.supersedes, ...(page.partOf ? [page.partOf] : [])])];
}

/** Which of these pages exist, by slug: their type and current version. */
async function knownPages(slugs: string[]): Promise<Map<string, { type: string; version: number }>> {
  const slugOf = new Map(slugs.slice(0, 200).map((slug) => [pageDigest(slug), slug]));
  const known = await brainFetch<{ pages: Array<{ page: string; type: string; version: number }> }>("/pages/versions", { pages: [...slugOf.keys()] });
  return new Map(known.pages.map((p) => [slugOf.get(p.page)!, { type: p.type, version: p.version }]));
}

export const spacesBrainWritePage: ToolDef = {
  name: "spaces-brain-write-page",
  description: [
    "Write one page of the user's second brain: the whole page file (YAML frontmatter + markdown body) under its slug.",
    "The page is checked against the brain's rules first; problems come back as errors to fix, and nothing is saved until it passes.",
    "Every page it links to, affects, is caused by, supersedes or is part of must already exist: write those pages first.",
    "Writing an existing slug replaces that page: open it with spaces-brain-read-page and edit: true, keep its facts, and pass the version you got. After you write a page, the answer has its new version.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      slug: { type: "string", description: "Lowercase letters, digits and hyphens; events start with their date (2026-12-07-…)." },
      type: { type: "string", enum: ["thing", "event"] },
      markdown: { type: "string", description: "The whole page: frontmatter between --- lines, then the body." },
      version: { type: "number", description: "Only to replace a page: the version you opened (spaces-brain-read-page with edit: true) or last wrote." },
    },
    required: ["slug", "type", "markdown"],
  },
  userOnly: true,
  async handler(args) {
    const slug = strArg(args["slug"]);
    const type = strArg(args["type"]);
    const markdown = typeof args["markdown"] === "string" ? args["markdown"] : "";
    if (!SLUG_RE.test(slug)) return err(`slug "${slug}" must be lowercase letters, digits and hyphens.`);
    if (type !== "thing" && type !== "event") return err('type must be "thing" or "event".');
    const { page, errors } = parsePage(`${type}/${slug}.md`, markdown);
    if (!page || errors.length) return err(`The page has problems; fix them and write it again:\n- ${errors.join("\n- ")}`);
    if (page.status === "validated") return err('status "validated" is the owner\'s to set, after they checked the page: write status: draft.');
    if (page.kind === "person") return err("Person pages are written with spaces-brain-write-person (it keeps their notes).");
    try {
      const targets = targetsOf(page);
      const bySlug = await knownPages([...new Set([slug, ...targets])]);
      const missing = targets.filter((t) => t !== slug && !bySlug.has(t));
      if (missing.length) return err(`These pages don't exist yet: ${missing.join(", ")}. Write them first, or remove the references.`);
      const wrongType = [...page.affects, ...(page.partOf ? [page.partOf] : [])].filter((t) => bySlug.get(t)?.type === "event");
      if (wrongType.length) return err(`affects and partOf must name thing pages, not events: ${wrongType.join(", ")}.`);
      const current = bySlug.get(slug);
      if (current && current.type !== type) return err(`${slug} is already a ${current.type} page; keep its type.`);
      // Search shows a page's text too, but may be behind: a page is replaced only from the version it was opened at.
      const version = Number(args["version"]) || undefined;
      if (current && version === undefined) return err(`${slug} already exists. Open it with spaces-brain-read-page (docId "${slug}", edit: true), keep its facts, and write it again with the version you get.`);
      if (current && version !== current.version) return err(`${slug} changed since you opened it. Open it again with spaces-brain-read-page (edit: true), add your change to that text, and write it with its version.`);
      if (current) {
        const before = await brainFile(slug);
        if (before && parsePage(`${type}/${slug}.md`, before.markdown).page?.status === "validated") {
          return err(`${slug} was checked by the brain's owner (status: validated): it isn't replaced. Record what changed on an event page that affects it.`);
        }
      }
      const saved = await brainFetch<{ pageId: string; version: number }>("/page", {
        page: pageDigest(slug),
        slug,
        type,
        file: fileText(markdown),
        title: page.title,
        oneLiner: page.oneLiner,
        ...sealedNamesOf(page),
        fields: pageFieldsOf(page),
        ...(current ? { baseVersion: current.version } : {}),
      });
      return ok(`Saved ${type}/${slug} (${saved.pageId}, version ${saved.version}).`);
    } catch (e) {
      return err(`Could not save ${slug}: ${errMsg(e)}`);
    }
  },
};

export const spacesBrainItemDone: ToolDef = {
  name: "spaces-brain-item-done",
  description: [
    "Mark one item of the batch as built (ok: true) once every page from it is written, or as failed (ok: false, with the reason).",
    "Call it for each item as you finish it: the user's card shows the progress, and if the build stops halfway only the unfinished items are redone.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      runId: { type: "string", description: "The batch's runId from spaces-brain-start-build." },
      itemId: { type: "string", description: "The item's id from spaces-brain-start-build." },
      ok: { type: "boolean" },
      reason: REASON_PROPERTY,
    },
    required: ["runId", "itemId", "ok"],
  },
  userOnly: true,
  async handler(args) {
    const runId = strArg(args["runId"]);
    const itemId = strArg(args["itemId"]);
    if (!runId || !itemId) return err("spaces-brain-item-done needs the runId and the item's id from spaces-brain-start-build.");
    const done = args["ok"] === true;
    try {
      await brainFetch("/build/item", { runId, itemId, ok: done, ...reasonOf(done, args["reason"]) });
      return ok(done ? `Item ${itemId} marked built.` : `Item ${itemId} marked failed.`);
    } catch (e) {
      return err(`Could not mark item ${itemId}: ${errMsg(e)}`);
    }
  },
};

interface PageCheck {
  /** Pages by id, in the problems' text too. */
  problems: { page: string; problems: string[] }[];
  /** The slug of each of those ids that is a page. */
  names: { page: string; slug: string | null }[];
}

const PAGE_IDS_RE = /p_[0-9a-f]{20}/g;

/** The page's problems with slugs for ids. A page that doesn't exist has no name in the brain: it is read from the page naming it. */
async function namedProblems(page: PageCheck["problems"][number], names: Map<string, string>): Promise<{ slug: string; problems: string[] }> {
  const problems = page.problems.map((problem) => problem.replace(PAGE_IDS_RE, (id) => names.get(id) ?? id));
  const slug = names.get(page.page) ?? page.page;
  if (!problems.some((problem) => problem.match(PAGE_IDS_RE))) return { slug, problems };
  const file = await brainFile(page.page).catch(() => null);
  const targets = file && file.type !== "task" ? targetsOf(parsePage(`${file.type}/${page.page}.md`, file.markdown).page!).filter((target) => SLUG_RE.test(target)) : [];
  if (targets.length === 0) return { slug, problems };
  const known = await knownPages(targets).catch(() => null);
  const missing = known ? targets.slice(0, 200).filter((target) => !known.has(target)) : [];
  return { slug, problems: missing.length ? [...problems, `not pages: ${missing.join(", ")}`] : problems };
}

/** At most this many pages are opened to name what they wrongly point at. */
const NAMED_PAGES = 20;

export const spacesBrainCheckPages: ToolDef = {
  name: "spaces-brain-check-pages",
  description: [
    "Check how the brain's pages point at each other: every link goes to a page that exists, every footnote cites a source in the brain, events affect things and are caused by / supersede events, and partOf points at a thing without looping.",
    "Call it after writing the batch's pages and before spaces-brain-finish-build. Fix every problem it lists (rewrite the page with spaces-brain-write-page) and call it again until it reports none.",
    "Pass slugs to check only those pages; omit them to check every page.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      slugs: { type: "array", items: { type: "string" }, description: "Slugs of the pages to check (default: every page)." },
    },
  },
  userOnly: true,
  async handler(args) {
    const slugs = Array.isArray(args["slugs"]) ? args["slugs"].map(strArg).filter(Boolean) : undefined;
    try {
      const res = await brainFetch<PageCheck>("/pages/check", slugs ? { pages: slugs.map(pageRef).filter((ref) => /^[0-9a-f]{64}$/.test(ref)) } : {});
      const names = new Map(res.names.flatMap((name) => (name.slug ? [[name.page, name.slug] as const] : [])));

      const lines: string[] = [];
      if (res.problems.length === 0) {
        lines.push("No problems found.");
      } else {
        lines.push(`${res.problems.length} page(s) have problems; fix each and check again:`);
        const named = await Promise.all(res.problems.slice(0, NAMED_PAGES).map((page) => namedProblems(page, names)));
        const rest = res.problems.slice(NAMED_PAGES).map((page) => ({ slug: names.get(page.page) ?? page.page, problems: page.problems.map((problem) => problem.replace(PAGE_IDS_RE, (id) => names.get(id) ?? id)) }));
        for (const page of [...named, ...rest]) {
          lines.push(`- ${page.slug}:`, ...page.problems.map((problem) => `    - ${problem}`));
        }
      }
      return ok(lines.join("\n"));
    } catch (e) {
      return err(`Could not check the pages: ${errMsg(e)}`);
    }
  },
};

export const spacesBrainFinishBuild: ToolDef = {
  name: "spaces-brain-finish-build",
  description: "End the batch started with spaces-brain-start-build. ok: true when every item in it was built; false (with the reason) leaves them waiting for the next Build all. The answer says whether more sources wait; they are built by the person's next Build all, not in this run.",
  inputSchema: {
    type: "object",
    properties: {
      runId: { type: "string" },
      ok: { type: "boolean" },
      reason: REASON_PROPERTY,
    },
    required: ["runId", "ok"],
  },
  userOnly: true,
  async handler(args) {
    const runId = strArg(args["runId"]);
    if (!runId) return err("spaces-brain-finish-build needs the runId from spaces-brain-start-build.");
    const done = args["ok"] === true;
    try {
      const res = await brainFetch<{ waiting?: number }>("/build/finish", { runId, ok: done, ...reasonOf(done, args["reason"]) });
      const batchResult = done ? "This batch is done." : "This batch is marked failed; its items wait for the next Build all.";
      const waiting = res.waiting ?? 0;
      if (waiting > 0) {
        return ok(`${batchResult}\n${waiting} more source(s) are waiting for the person's next Build all. Do not start another batch in this run.`);
      }
      return ok(`${batchResult}\nNothing else is waiting.`);
    } catch (e) {
      return err(`Could not finish the build: ${errMsg(e)}`);
    }
  },
};

export const brainBuildTools: readonly ToolDef[] = [
  ...brainPeopleTaskTools,
  spacesBrainStartBuild,
  spacesBrainAddCall,
  spacesBrainWritePage,
  spacesBrainCheckPages,
  spacesBrainItemDone,
  spacesBrainFinishBuild,
];

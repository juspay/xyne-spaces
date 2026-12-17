import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { errMsg } from "./errors.js";
import { signalArtifacts } from "./panel-signals.js";
import { detectLinkProvider, normalizeExternalUrl, recordConversationArtifact } from "./conversation-artifacts.js";

const log = createLogger("panel-focus");

export const OPEN_IN_PANEL_TOOL = "open-in-panel";
export const SHOW_AGENT_THREADS_TOOL = "show-agent-threads";

const REQUEST_TTL_SECONDS = 600;
const MAX_LISTED_TITLES = 10;
const XYNE_AI_TRIGGER = "chat";

const focusKey = (conversationId: string): string => `claw:panel-focus:${conversationId}`;
const preferenceKey = (conversationId: string): string => `claw:thread-preference:${conversationId}`;

export type PanelFocus =
  | { artifactId: string; at: number }
  | { browser: true; at: number }
  | { panel: true; at: number };

export interface ThreadPreference {
  showChannelAgentThreads: boolean;
  at: number;
}

type FocusTarget = { artifactId: string } | { browser: true } | { panel: true };

export interface OpenInPanelResult {
  ok: boolean;
  content: string;
  unavailable?: boolean;
}

interface TitledArtifact {
  id: string;
  title: string;
}

interface ThreadRun {
  runId: string;
  userId: string;
  conversationId: string;
  orgId: string;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function validTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function parsePanelFocus(raw: string | null): PanelFocus | null {
  const parsed = parseJson(raw);
  if (!parsed || !validTime(parsed["at"])) return null;
  const at = parsed["at"];
  if (parsed["browser"] === true) return { browser: true, at };
  if (parsed["panel"] === true) return { panel: true, at };
  const artifactId = parsed["artifactId"];
  if (typeof artifactId !== "string" || !artifactId) return null;
  return { artifactId, at };
}

export function parseThreadPreference(raw: string | null): ThreadPreference | null {
  const parsed = parseJson(raw);
  if (!parsed || !validTime(parsed["at"])) return null;
  const show = parsed["showChannelAgentThreads"];
  if (typeof show !== "boolean") return null;
  return { showChannelAgentThreads: show, at: parsed["at"] };
}

export async function readPanelFocus(conversationId: string): Promise<PanelFocus | null> {
  return parsePanelFocus(await redisService.getConnection().get(focusKey(conversationId)));
}

export async function readThreadPreference(conversationId: string): Promise<ThreadPreference | null> {
  return parseThreadPreference(await redisService.getConnection().get(preferenceKey(conversationId)));
}

async function store(key: string, conversationId: string, value: object): Promise<void> {
  await redisService.getConnection().set(key, JSON.stringify({ ...value, at: Date.now() }), "EX", REQUEST_TTL_SECONDS);
  signalArtifacts(conversationId);
}

export function matchArtifactByTitle<T extends TitledArtifact>(artifacts: readonly T[], query: string): T | null {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return null;
  return (
    artifacts.find((artifact) => artifact.title.trim().toLowerCase() === wanted) ??
    artifacts.find((artifact) => artifact.title.toLowerCase().includes(wanted)) ??
    null
  );
}

function unavailable(content: string): OpenInPanelResult {
  return { ok: false, content, unavailable: true };
}

async function threadRun(userId: string, sessionId: string | null | undefined): Promise<ThreadRun | OpenInPanelResult> {
  const runId = text(sessionId);
  if (!runId) return unavailable("Only a running agent can change the thread's panel.");
  const run = await prisma.agentRun.findUnique({
    where: { sessionId: runId },
    select: { userId: true, triggerSource: true, conversationId: true, orgId: true },
  });
  if (!run || run.userId !== userId) return unavailable("This run can't change a panel.");
  if (run.triggerSource === XYNE_AI_TRIGGER) {
    return unavailable("On the Xyne AI screen, open pages with open-url instead.");
  }
  if (!run.conversationId) return unavailable("This run has no conversation with a panel.");
  return { runId, userId: run.userId, conversationId: run.conversationId, orgId: run.orgId };
}

async function recordPage(url: string, title: string, run: ThreadRun): Promise<string | OpenInPanelResult> {
  if (!/^https?:\/\//i.test(url)) return { ok: false, content: "Error: url must be an absolute http(s) URL." };
  const normalized = normalizeExternalUrl(url);
  if (!normalized) return { ok: false, content: "Error: url could not be parsed." };
  const recorded = await recordConversationArtifact({
    conversationId: run.conversationId,
    runId: run.runId,
    kind: "PAGE",
    refService: "EXTERNAL",
    refId: normalized,
    url,
    provider: detectLinkProvider(normalized),
    title: title || new URL(url).host,
    createdByUserId: run.userId,
    orgId: run.orgId,
  });
  if (!recorded) return { ok: false, content: `Could not add ${url} to this conversation. Share the link instead.` };
  return recorded.id;
}

async function findFile(conversationId: string, file: string): Promise<string | OpenInPanelResult> {
  const artifacts = await prisma.conversationArtifact.findMany({
    where: { conversationId, status: { not: "DELETED" } },
    orderBy: { createdAt: "desc" },
    select: { id: true, title: true },
  });
  const match = matchArtifactByTitle(artifacts, file);
  if (match) return match.id;
  if (artifacts.length === 0) {
    return { ok: false, content: `There is nothing named "${file}" in this conversation yet.` };
  }
  const titles = artifacts
    .slice(0, MAX_LISTED_TITLES)
    .map((artifact) => artifact.title)
    .join(", ");
  return { ok: false, content: `There is nothing named "${file}" in this conversation. It has: ${titles}.` };
}

async function resolveTarget(
  args: { url: string; file: string; browser: boolean; title: string },
  run: ThreadRun,
): Promise<{ target: FocusTarget; label: string } | OpenInPanelResult> {
  if (args.url) {
    const found = await recordPage(args.url, args.title, run);
    return typeof found === "string" ? { target: { artifactId: found }, label: args.url } : found;
  }
  if (args.file) {
    const found = await findFile(run.conversationId, args.file);
    return typeof found === "string" ? { target: { artifactId: found }, label: args.file } : found;
  }
  if (args.browser) return { target: { browser: true }, label: "an empty browser tab" };
  return { target: { panel: true }, label: "the workspace panel" };
}

export async function openInThreadPanel(input: {
  userId: string;
  sessionId: string | null | undefined;
  args: Record<string, unknown>;
}): Promise<OpenInPanelResult> {
  const url = text(input.args["url"]);
  const file = text(input.args["file"]);
  const browser = input.args["browser"] === true;
  const panel = input.args["panel"] === true;
  if (!url && !file && !browser && !panel) {
    return {
      ok: false,
      content:
        "Error: pass `url` (an absolute http(s) link), `file` (a name from this conversation), " +
        "`browser: true` for an empty browser tab, or `panel: true` to just open the panel.",
    };
  }
  const run = await threadRun(input.userId, input.sessionId);
  if (!("runId" in run)) return run;

  try {
    const resolved = await resolveTarget({ url, file, browser, title: text(input.args["title"]) }, run);
    if (!("target" in resolved)) return resolved;
    await store(focusKey(run.conversationId), run.conversationId, resolved.target);
    log.info(`[panel-focus] open run=${run.runId} conversation=${run.conversationId} kind=${Object.keys(resolved.target)[0]}`);
    return {
      ok: true,
      content:
        `Opened ${resolved.label} in the workspace panel beside the conversation. ` +
        `It shows when the user has the thread open.`,
    };
  } catch (err) {
    log.warn(`[panel-focus] open failed run=${run.runId}: ${errMsg(err)}`);
    return { ok: false, content: `Could not open ${url || file || (browser ? "a browser tab" : "the panel")}.` };
  }
}

export async function setThreadAgentThreadsPreference(input: {
  userId: string;
  sessionId: string | null | undefined;
  args: Record<string, unknown>;
}): Promise<OpenInPanelResult> {
  const show = input.args["show"];
  if (typeof show !== "boolean") {
    return { ok: false, content: "Error: pass `show: true` to list agent threads in the sidebar, or `show: false` to hide them." };
  }
  const run = await threadRun(input.userId, input.sessionId);
  if (!("runId" in run)) return run;

  try {
    await store(preferenceKey(run.conversationId), run.conversationId, { showChannelAgentThreads: show });
    log.info(`[panel-focus] sidebar agent threads run=${run.runId} show=${show}`);
    return {
      ok: true,
      content: show
        ? "Turned on agent threads under channels in the sidebar. The user can turn it off in Settings → Preferences."
        : "Turned off agent threads under channels in the sidebar. The user can turn it back on in Settings → Preferences.",
    };
  } catch (err) {
    log.warn(`[panel-focus] sidebar preference failed run=${run.runId}: ${errMsg(err)}`);
    return { ok: false, content: "Could not change the sidebar setting. Tell the user it is in Settings → Preferences." };
  }
}

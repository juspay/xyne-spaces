import { randomUUID } from "node:crypto";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { errMsg } from "./errors.js";
import { signalArtifacts } from "./panel-signals.js";
import { detectLinkProvider, normalizeExternalUrl, recordConversationArtifact } from "./conversation-artifacts.js";

const log = createLogger("panel-focus");

export const OPEN_IN_PANEL_TOOL = "open-in-panel";
export const SHOW_AGENT_THREADS_TOOL = "show-agent-threads";
export const WORKSPACE_PANEL_TOOL = "workspace-panel";

export const PANEL_SECTIONS = ["changes", "previews", "artifacts", "files", "links"] as const;
export type PanelSection = (typeof PANEL_SECTIONS)[number];

const REQUEST_TTL_SECONDS = 600;
const MAX_KEPT_COMMANDS = 20;
const MAX_LISTED_TITLES = 10;
const XYNE_AI_TRIGGER = "chat";

const commandsKey = (conversationId: string): string => `claw:panel-commands:${conversationId}`;
const preferenceKey = (conversationId: string, userId: string): string =>
  `claw:thread-preference:${conversationId}:${userId}`;

type PanelTarget =
  | { artifactId: string }
  | { browser: true }
  | { panel: true }
  | { home: true }
  | { newTab: true }
  | { section: PanelSection }
  | { closeTab: string }
  | { closePanel: true };

export type PanelCommand = PanelTarget & { id: string; at: number };

type OwnedPanelCommand = PanelCommand & { ownerId: string };

export interface ThreadPreference {
  showChannelAgentThreads: boolean;
  at: number;
}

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

function isSection(value: unknown): value is PanelSection {
  return typeof value === "string" && (PANEL_SECTIONS as readonly string[]).includes(value);
}

function parseTarget(parsed: Record<string, unknown>): PanelTarget | null {
  if (parsed["browser"] === true) return { browser: true };
  if (parsed["panel"] === true) return { panel: true };
  if (parsed["home"] === true) return { home: true };
  if (parsed["newTab"] === true) return { newTab: true };
  if (parsed["closePanel"] === true) return { closePanel: true };
  if (isSection(parsed["section"])) return { section: parsed["section"] };
  if (typeof parsed["closeTab"] === "string") return { closeTab: parsed["closeTab"] };
  const artifactId = parsed["artifactId"];
  return typeof artifactId === "string" && artifactId ? { artifactId } : null;
}

export function parsePanelCommand(raw: string | null): OwnedPanelCommand | null {
  const parsed = parseJson(raw);
  if (!parsed || !validTime(parsed["at"])) return null;
  const id = parsed["id"];
  const ownerId = parsed["ownerId"];
  if (typeof id !== "string" || !id || typeof ownerId !== "string" || !ownerId) return null;
  const target = parseTarget(parsed);
  return target ? { ...target, id, at: parsed["at"], ownerId } : null;
}

export function parseThreadPreference(raw: string | null): ThreadPreference | null {
  const parsed = parseJson(raw);
  if (!parsed || !validTime(parsed["at"])) return null;
  const show = parsed["showChannelAgentThreads"];
  if (typeof show !== "boolean") return null;
  return { showChannelAgentThreads: show, at: parsed["at"] };
}

const PANEL_READ_TIMEOUT_MS = 500;

function withinReadLimit<T>(read: Promise<T>, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), PANEL_READ_TIMEOUT_MS);
  });
  return Promise.race([read.catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

export async function readPanelCommands(
  conversationId: string,
  requesterAliases: readonly string[],
): Promise<PanelCommand[]> {
  const raws = await withinReadLimit(redisService.getConnection().lrange(commandsKey(conversationId), 0, -1), []);
  const commands: PanelCommand[] = [];
  for (const raw of raws) {
    const parsed = parsePanelCommand(raw);
    if (!parsed || !requesterAliases.includes(parsed.ownerId)) continue;
    const { ownerId: _ownerId, ...command } = parsed;
    commands.push(command);
  }
  return commands;
}

export async function readThreadPreference(
  conversationId: string,
  requesterAliases: readonly string[],
): Promise<ThreadPreference | null> {
  const ids = [...new Set(requesterAliases)].filter(Boolean);
  if (ids.length === 0) return null;
  const raws = await withinReadLimit<(string | null)[]>(
    redisService.getConnection().mget(ids.map((id) => preferenceKey(conversationId, id))),
    [],
  );
  let latest: ThreadPreference | null = null;
  for (const raw of raws) {
    const preference = parseThreadPreference(raw);
    if (preference && (!latest || preference.at > latest.at)) latest = preference;
  }
  return latest;
}

async function store(key: string, conversationId: string, value: object): Promise<void> {
  await redisService.getConnection().set(key, JSON.stringify({ ...value, at: Date.now() }), "EX", REQUEST_TTL_SECONDS);
  signalArtifacts(conversationId);
}

async function sendCommand(conversationId: string, ownerId: string, target: PanelTarget): Promise<void> {
  const key = commandsKey(conversationId);
  const command: OwnedPanelCommand = { ...target, id: randomUUID(), at: Date.now(), ownerId };
  await redisService
    .getConnection()
    .multi()
    .rpush(key, JSON.stringify(command))
    .ltrim(key, -MAX_KEPT_COMMANDS, -1)
    .expire(key, REQUEST_TTL_SECONDS)
    .exec();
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
): Promise<{ target: PanelTarget; label: string } | OpenInPanelResult> {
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
    await sendCommand(run.conversationId, run.userId, resolved.target);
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
    await store(preferenceKey(run.conversationId, run.userId), run.conversationId, { showChannelAgentThreads: show });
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

function panelTarget(args: Record<string, unknown>): { target: PanelTarget; done: string } | string {
  const action = text(args["action"]);
  if (action === "home") return { target: { home: true }, done: "Showed the panel's Home." };
  if (action === "new-tab") return { target: { newTab: true }, done: "Opened a new tab in the panel." };
  if (action === "close-panel") {
    return { target: { closePanel: true }, done: "Closed the workspace panel beside the thread." };
  }
  if (action === "close-tab") {
    const tab = text(args["tab"]);
    return {
      target: { closeTab: tab },
      done: tab ? `Closed the "${tab}" tab in the panel, if it was open.` : "Closed the panel's current tab.",
    };
  }
  if (action === "section") {
    const section = text(args["section"]).toLowerCase();
    if (section === "browser") return { target: { browser: true }, done: "Opened a browser tab in the panel." };
    if (isSection(section)) return { target: { section }, done: `Showed ${section} in the panel.` };
    return `Error: section must be one of browser, ${PANEL_SECTIONS.join(", ")}.`;
  }
  return "Error: action must be one of home, new-tab, section, close-tab, close-panel.";
}

export async function controlThreadPanel(input: {
  userId: string;
  sessionId: string | null | undefined;
  args: Record<string, unknown>;
}): Promise<OpenInPanelResult> {
  const wanted = panelTarget(input.args);
  if (typeof wanted === "string") return { ok: false, content: wanted };
  const run = await threadRun(input.userId, input.sessionId);
  if (!("runId" in run)) return run;

  try {
    await sendCommand(run.conversationId, run.userId, wanted.target);
    log.info(`[panel-focus] control run=${run.runId} conversation=${run.conversationId} kind=${Object.keys(wanted.target)[0]}`);
    return { ok: true, content: `${wanted.done} It applies when the user has the thread open.` };
  } catch (err) {
    log.warn(`[panel-focus] control failed run=${run.runId}: ${errMsg(err)}`);
    return { ok: false, content: "Could not change the panel." };
  }
}

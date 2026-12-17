import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { errMsg } from "./errors.js";
import { signalArtifacts } from "./panel-signals.js";
import { detectLinkProvider, normalizeExternalUrl, recordConversationArtifact } from "./conversation-artifacts.js";

const log = createLogger("panel-focus");

export const OPEN_IN_PANEL_TOOL = "open-in-panel";

const FOCUS_TTL_SECONDS = 600;
const MAX_LISTED_TITLES = 10;
const XYNE_AI_TRIGGER = "chat";

const focusKey = (conversationId: string): string => `claw:panel-focus:${conversationId}`;

export interface PanelFocus {
  artifactId: string;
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

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function parsePanelFocus(raw: string | null): PanelFocus | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PanelFocus>;
    if (typeof parsed.artifactId !== "string" || !parsed.artifactId) return null;
    if (typeof parsed.at !== "number" || !Number.isFinite(parsed.at)) return null;
    return { artifactId: parsed.artifactId, at: parsed.at };
  } catch {
    return null;
  }
}

export async function readPanelFocus(conversationId: string): Promise<PanelFocus | null> {
  const raw = await redisService.getConnection().get(focusKey(conversationId));
  return parsePanelFocus(raw);
}

async function focusPanel(conversationId: string, artifactId: string): Promise<void> {
  const focus: PanelFocus = { artifactId, at: Date.now() };
  await redisService.getConnection().set(focusKey(conversationId), JSON.stringify(focus), "EX", FOCUS_TTL_SECONDS);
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

async function recordPage(
  url: string,
  title: string,
  run: { runId: string; userId: string; conversationId: string; orgId: string },
): Promise<string | OpenInPanelResult> {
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

export async function openInThreadPanel(input: {
  userId: string;
  sessionId: string | null | undefined;
  args: Record<string, unknown>;
}): Promise<OpenInPanelResult> {
  const url = text(input.args["url"]);
  const file = text(input.args["file"]);
  if (!url && !file) {
    return { ok: false, content: "Error: pass `url` (an absolute http(s) link) or `file` (a name from this conversation)." };
  }
  const runId = text(input.sessionId);
  if (!runId) return unavailable("Only a running agent can open things in the panel.");

  const run = await prisma.agentRun.findUnique({
    where: { sessionId: runId },
    select: { userId: true, triggerSource: true, conversationId: true, orgId: true },
  });
  if (!run || run.userId !== input.userId) return unavailable("This run can't open things in a panel.");
  if (run.triggerSource === XYNE_AI_TRIGGER) {
    return unavailable("On the Xyne AI screen, open pages with open-url instead.");
  }
  if (!run.conversationId) return unavailable("This run has no conversation with a panel.");

  const target = { runId, userId: run.userId, conversationId: run.conversationId, orgId: run.orgId };
  try {
    const found = url ? await recordPage(url, text(input.args["title"]), target) : await findFile(target.conversationId, file);
    if (typeof found !== "string") return found;
    await focusPanel(target.conversationId, found);
    log.info(`[panel-focus] open run=${runId} conversation=${target.conversationId} kind=${url ? "url" : "file"}`);
    const label = url || file;
    return {
      ok: true,
      content:
        `Opened ${label} in the workspace panel beside the conversation. ` +
        `If the user doesn't have the panel open, it waits under the panel's Home.`,
    };
  } catch (err) {
    log.warn(`[panel-focus] open failed run=${runId}: ${errMsg(err)}`);
    return { ok: false, content: `Could not open ${url || file} in the panel.` };
  }
}

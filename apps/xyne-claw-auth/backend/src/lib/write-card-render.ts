import { randomUUID } from "node:crypto";
import { buildTicketProposalFlow, buildWriteApprovalFlow, visibleText, type ApprovalPart, type FlowDefinition } from "xyne-claw-shared";
import { createLogger } from "../logger.js";
import { buildAgentUpdateCardFlow } from "./agent-update-card.js";
import { isAgentRunUser } from "./agent-owned-run.js";
import { errMsg } from "./errors.js";
import { postFlowCard, type XyneAiCardTarget } from "./flow-card-delivery.js";
import { looksLikeMemberIdList, type SpacesPostTarget } from "./spaces-post-target.js";

const log = createLogger("write-card");

type TicketCardPriority = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
const TICKET_CARD_PRIORITIES: TicketCardPriority[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];

export interface PendingWriteAction {
  serverType: string;
  tool: string;
  params: Record<string, unknown>;
  userId: string;
  signature: string;
  /** Signed in when a subagent's own credential decided the call; the approval
   *  resolves that credential from it. See writeActionPayload in routes/mcp.ts. */
  subagentId?: string;
  /** Signed in when an agent the run called queued it: its connection runs it. */
  queuedBy?: string;
}

/** Routing the card is bound to. Empty strings give absent fields one form. */
export interface WriteCardIdentity {
  agentSlug: string;
  spacesAppId: string;
  channelId?: string | undefined;
  conversationId?: string | undefined;
}

export interface WriteCardAction {
  serverType: string;
  tool: string;
  params: Record<string, unknown>;
  userId: string;
  signature: string;
  agentSlug: string;
  subagentId?: string;
  queuedBy?: string;
  /** This card's own id, signed with where it was posted: it runs once, and only from there. */
  cardId: string;
  channelId?: string;
  conversationId?: string;
  /** Claw's original signature — how a surface that also renders raw pending
   *  actions knows which one this card stands in for. */
  pendingSignature: string;
}

/** How a tool's card is headed, and its arguments' labels in the order they read best. Any other argument follows under its own name. */
const CARDS: Record<string, { heading: string; labels: Record<string, string> }> = {
  "user-send-message": { heading: "Send Message as You", labels: { content: "Message" } },
  "spaces-create-ticket": { heading: "Create Ticket", labels: { title: "Title", description: "Description", dynamicFields: "Fields", priority: "Priority", assignedTo: "Assignee", eta: "ETA", tags: "Tags" } },
  "spaces-send-ticket-email": { heading: "Send Email from Ticket", labels: { to: "To", cc: "Cc", bcc: "Bcc", subject: "Subject", body: "Message" } },
  "spaces-create-bulk-tickets": { heading: "Create Tickets", labels: {} },
  "spaces-update-bulk-tickets": { heading: "Update Tickets", labels: {} },
  "spaces-schedule-call": { heading: "Schedule Call", labels: { title: "Title", startsAt: "Starts", endsAt: "Ends" } },
  "spaces-memory-create": { heading: "Save to Knowledge Base", labels: { docType: "Type", query: "Summary", tags: "Tags", content: "Content" } },
  "create-skill": { heading: "Create Skill", labels: { name: "Name", slug: "Slug", description: "Description", content: "Content" } },
};

/** Per-value cap on an approval card. */
const MAX_APPROVAL_VALUE_CHARS = 20_000;

/** Longer JSON is shown on one line. */
const MAX_INDENTED_CHARS = 2_000;

/** `text` as the approver reads it: whole, or with how much is left out. */
function approvalText(text: string): string {
  const left = text.length - MAX_APPROVAL_VALUE_CHARS;
  return left > 0 ? `${text.slice(0, MAX_APPROVAL_VALUE_CHARS)}\n…${left} more characters not shown` : text;
}

function valueText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((v) => typeof v === "string" && !/[,\n]/.test(v))) return value.join(", ");
  const compact = JSON.stringify(value) ?? "";
  if (compact.length > MAX_INDENTED_CHARS) return compact;
  const indented = JSON.stringify(value, null, 2);
  return indented.length > MAX_APPROVAL_VALUE_CHARS ? compact : indented;
}

/** `text` as it is: what doesn't show written out, and mention and emoji tokens left as text (a chat renders them even inside code). */
const plain = (text: string): string => visibleText(text.replace(/\r\n/g, "\n")).replace(/<(?=(?:userid|channelid|groupid|broadcast):)|x(?=emoji:)|!(?=\[:)/g, "$&\u200b");

/** One argument: a short single-line value beside its label, any other below it. Values are always code, never formatting. */
function argumentParts(label: string, value: unknown): ApprovalPart[] {
  const text = plain(valueText(value));
  if (!text) return [`${label} _(empty)_`];
  if (text.length <= 200 && !/[\n`]|^\s|\s$/.test(text)) return [`${label} \`${text}\``];
  return [`${label} _${text.length} characters, below_`, { code: approvalText(text) }];
}

const nameLabel = (key: string): string => (/^[\w.-]+$/.test(key) ? `**${key}:**` : `\`${plain(JSON.stringify(key)).replace(/`/g, "'")}\`:`);

/** A ticket of a bulk call, one argument after another. */
const ticketText = (ticket: unknown): string =>
  ticket && typeof ticket === "object" && !Array.isArray(ticket)
    ? Object.entries(ticket).map(([key, value]) => `${key}: ${valueText(value).replace(/\n/g, "\n    ")}`).join("\n")
    : valueText(ticket);

/**
 * What the approver reads: every argument of the call (repo, branch, diff, recipient), so what is
 * read is what runs. `shown`: arguments the card shows some other way. `postTarget`: who a message goes to.
 */
export function formatActionDescription(
  tool: string,
  params: Record<string, unknown>,
  options: { channelName?: string; shown?: ReadonlySet<string>; postTarget?: SpacesPostTarget | null } = {},
): ApprovalPart[] {
  const card = CARDS[tool];
  const parts: ApprovalPart[] = [`**${card?.heading ?? tool}**`];
  const shown = new Set(options.shown);
  const { postTarget } = options;
  const channelName = options.channelName ?? postTarget?.channelName ?? undefined;
  const named = (name: string): string => `\`${plain(name).replace(/[`\n]/g, "'")}\``;
  const channel = channelName && !looksLikeMemberIdList(channelName) ? named(`#${channelName}`) : null;
  const people = postTarget?.directMessage?.with ?? [];
  const directMessage = `a direct message${people.length > 0 ? ` with ${people.map(named).join(", ")}` : ""}`;
  // An id is left out only where the name says the same.
  if (params["channelId"] && channelName) {
    if (channel) shown.add("channelId");
    parts.push(`**Destination:** ${channel ?? directMessage}`);
  } else if (tool === "user-send-message" && params["conversationId"]) {
    const where = postTarget?.directMessage ? ` in ${directMessage}` : channel ? ` in ${channel}` : "";
    const author = postTarget?.thread?.author;
    parts.push(`**Destination:** reply in an existing thread${where}${author ? `, started by ${named(author)}` : ""}`);
  }
  const tickets = tool.endsWith("-bulk-tickets") && Array.isArray(params["tickets"]) ? (params["tickets"] as unknown[]) : null;
  if (tickets) shown.add("tickets");

  const labels = card?.labels ?? {};
  for (const key of [...Object.keys(labels), ...Object.keys(params).filter((k) => !Object.hasOwn(labels, k))]) {
    const value = params[key];
    if (value === undefined || shown.has(key)) continue;
    parts.push(...argumentParts(Object.hasOwn(labels, key) ? `**${labels[key]}:**` : nameLabel(key), value));
  }
  tickets?.forEach((ticket, i) => parts.push(`**Ticket ${i + 1} of ${tickets.length}**`, { code: approvalText(plain(ticketText(ticket))) }));
  return parts;
}

export function readPendingWriteAction(raw: unknown): PendingWriteAction | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const serverType = typeof r["serverType"] === "string" ? r["serverType"] : "";
  const tool = typeof r["tool"] === "string" ? r["tool"] : "";
  const userId = typeof r["userId"] === "string" ? r["userId"] : "";
  const signature = typeof r["signature"] === "string" ? r["signature"] : "";
  if (!serverType || !tool || !userId || !signature) return null;
  const subagentId = typeof r["subagentId"] === "string" ? r["subagentId"] : "";
  const queuedBy = typeof r["queuedBy"] === "string" ? r["queuedBy"] : "";
  return {
    serverType,
    tool,
    params: r["params"] && typeof r["params"] === "object" ? (r["params"] as Record<string, unknown>) : {},
    userId,
    signature,
    ...(subagentId ? { subagentId } : {}),
    ...(queuedBy ? { queuedBy } : {}),
  };
}

/** What a card's signature covers besides the action: flow-action builds the same on the click. */
export function writeCardBinding(card: { agentSlug?: unknown; spacesAppId?: unknown; cardId?: unknown; channelId?: unknown; conversationId?: unknown }): Record<string, string> {
  const text = (v: unknown): string => (typeof v === "string" ? v : "");
  return {
    agentSlug: text(card.agentSlug),
    spacesAppId: text(card.spacesAppId),
    // A card posted before cards had an id signs the first two only.
    ...(card.cardId ? { cardId: text(card.cardId), channelId: text(card.channelId), conversationId: text(card.conversationId) } : {}),
  };
}

/** The card's signature covers the action, the session's agent and app, the card's own id and where it is posted. */
export async function mintWriteCardAction(
  action: PendingWriteAction,
  id: WriteCardIdentity,
): Promise<WriteCardAction> {
  const { signAction, verifyActionSignature, writeActionPayload } = await import("../routes/mcp.js");
  const pendingActionPayload = writeActionPayload(action);
  if (!verifyActionSignature(pendingActionPayload, action.signature)) {
    throw new Error("Invalid pending write-action signature");
  }
  const cardId = randomUUID();
  return {
    ...pendingActionPayload,
    signature: signAction({ ...pendingActionPayload, ...writeCardBinding({ ...id, cardId }) }),
    agentSlug: id.agentSlug,
    cardId,
    ...(id.channelId !== undefined ? { channelId: id.channelId } : {}),
    ...(id.conversationId !== undefined ? { conversationId: id.conversationId } : {}),
    pendingSignature: action.signature,
  };
}

export function buildTicketProposalCardFlow(action: WriteCardAction, channelName?: string): FlowDefinition | null {
  if (action.tool !== "spaces-create-ticket") return null;
  const rawTitle = action.params["title"];
  const title = typeof rawTitle === "string" ? rawTitle.trim() : "";
  if (!title) return null;
  const { priority, eta, assignedTo } = action.params;
  const ticket = {
    title,
    ...(TICKET_CARD_PRIORITIES.includes(priority as TicketCardPriority) ? { priority: priority as TicketCardPriority } : {}),
    ...(typeof eta === "string" && eta ? { eta } : {}),
    ...(typeof assignedTo === "string" && assignedTo ? { assigneeId: assignedTo } : {}),
  };
  const shown = new Set([
    ...(title.length <= 80 && visibleText(title) === title ? ["title"] : []),
    ...(ticket.priority ? ["priority"] : []),
  ]);
  // Without its heading: the ticket card has its own.
  return buildTicketProposalFlow(ticket, action, formatActionDescription(action.tool, action.params, { shown, ...(channelName ? { channelName } : {}) }).slice(1));
}

/** `usedRichCard` tells the Spaces caller whether a flow-schema rejection can
 *  be retried with generic components. */
export async function buildWriteApprovalCardFlow(
  action: WriteCardAction,
  actionDesc: ApprovalPart[],
  orgId: string | null | undefined,
  channelName?: string,
): Promise<{ flow: FlowDefinition; usedRichCard: boolean }> {
  const agentUpdate = orgId
    ? await buildAgentUpdateCardFlow(action, orgId).catch((err: unknown) => {
        log.warn(`[write-card] agent update card not built, using the generic card: ${errMsg(err)}`);
        return null;
      })
    : null;
  if (agentUpdate) return { flow: agentUpdate, usedRichCard: true };
  // The ticket card always offers to continue; an agent's own run has no person to continue as.
  const ticket = isAgentRunUser(action.userId) ? null : buildTicketProposalCardFlow(action, channelName);
  return ticket
    ? { flow: ticket, usedRichCard: true }
    : { flow: buildWriteApprovalFlow(actionDesc, action, { canContinue: !isAgentRunUser(action.userId) }), usedRichCard: false };
}

/** Null is the fail-safe: no card, so the client suppresses nothing and the
 *  pending action stays approvable where it already is. */
export async function renderXyneAiWriteApprovalCard(args: {
  action: PendingWriteAction;
  target: XyneAiCardTarget;
}): Promise<FlowDefinition | null> {
  const { action, target } = args;

  let cardAction: WriteCardAction;
  try {
    cardAction = await mintWriteCardAction(action, {
      agentSlug: target.agentSlug,
      spacesAppId: target.spacesAppId ?? "",
      conversationId: target.conversationId,
    });
  } catch (err) {
    log.warn(`[write-card] xyne-ai card not minted: ${errMsg(err)}`);
    return null;
  }

  const { flow } = await buildWriteApprovalCardFlow(
    cardAction,
    formatActionDescription(cardAction.tool, cardAction.params),
    target.orgId,
  );
  const posted = await postFlowCard(
    { ...flow, data: { ...(flow.data ?? {}), pendingSignature: cardAction.pendingSignature } },
    target,
  );
  log.info(`[write-card] posted ${cardAction.tool} approval card conv=${target.conversationId}`);
  return posted;
}

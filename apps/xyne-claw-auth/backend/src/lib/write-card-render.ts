import { randomUUID } from "node:crypto";
import { approvalFields, buildTicketProposalFlow, buildWriteApprovalFlow, type FlowDefinition } from "xyne-claw-shared";
import { createLogger } from "../logger.js";
import { buildAgentUpdateCardFlow } from "./agent-update-card.js";
import { isAgentRunUser } from "./agent-owned-run.js";
import { errMsg } from "./errors.js";
import { encodedTerms } from "./write-action-terms.js";
import { postFlowCard, type XyneAiCardTarget } from "./flow-card-delivery.js";
import { mentionShorthandToText } from "xyne-claw-shared/mcp/mention-transform";
import { hasSealedText } from "xyne-claw-shared/text-refs";
import { looksLikeMemberIdList } from "./spaces-post-target.js";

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
  /** The conversation the run had, which its sealed texts open in; the card may be posted elsewhere. */
  runConversationId?: string | undefined;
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
  /** Only with sealed texts, and only when it isn't `conversationId`. */
  runConversationId?: string;
  /** Claw's original signature — how a surface that also renders raw pending
   *  actions knows which one this card stands in for. */
  pendingSignature: string;
}

/** A recipient list the approver can read, from an array or a bare string. */
function fieldList(value: unknown): string {
  if (Array.isArray(value)) return value.map((v) => String(v)).filter(Boolean).join(", ");
  return typeof value === "string" ? value.trim() : "";
}

export function formatActionDescription(tool: string, params: Record<string, unknown>, options?: { channelName?: string }): string {
  const finish = (lines: string[], displayed: string[]) => [...lines, ...approvalFields(params, displayed)].join("\n");

  if (tool === "user-send-message") {
    const content = mentionShorthandToText(params["content"] as string ?? "");
    const conversationId = params["conversationId"] as string | undefined;
    const channelId = params["channelId"] as string | undefined;
    const lines = [`**Send Message as You**`, ``];
    if (channelId) {
      const channelName = options?.channelName;
      lines.push(
        channelName && !looksLikeMemberIdList(channelName)
          ? `**Destination:** post NEW message to #${channelName}`
          : channelName
            ? `**Destination:** post NEW message in a direct message`
            : `**Destination:** post NEW message to a Spaces channel`,
      );
    } else if (conversationId) {
      lines.push(`**Destination:** reply in an existing thread`);
    }
    if (content) lines.push("", ...approvalFields({ Message: content }));
    return finish(lines, content && content === params["content"] ? ["content"] : []);
  }

  if (tool === "spaces-brain-add-chat-note") {
    // The person approves what goes into their brain, so the card shows the note whole (the tool takes at
    // most 20,000 characters; the card scrolls), as code like any other tool's arguments: the note is the
    // model's text, and must not render as a link or image on the card.
    const title = typeof params["title"] === "string" ? params["title"] : "";
    const full = typeof params["note"] === "string" ? params["note"] : "";
    // A longer note is refused when it runs; the card still never grows past the cap.
    const note = full.length > CHAT_NOTE_CARD_MAX_CHARS ? `${full.slice(0, CHAT_NOTE_CARD_MAX_CHARS)}\n… (too long: it will be refused)` : full;
    const fence = (text: string): string => "`".repeat(Math.max(3, longestBacktickRun(text) + 1));
    return [
      `**Save to your brain**`,
      `Your next Build all adds this note to your brain's pages.`,
      ``,
      `**Title:**`,
      fence(title), title, fence(title),
      `**Note:**`,
      fence(note), note, fence(note),
    ].join("\n");
  }

  if (tool === "spaces-create-ticket") {
    const title = params["title"] as string ?? "";
    const desc = params["description"] as string ?? "";
    const lines = ["**Create Ticket**", "", ...approvalFields({ Title: title })];
    if (desc) lines.push(...approvalFields({ Description: desc }));
    return finish(lines, desc ? ["title", "description"] : ["title"]);
  }

  if (tool === "spaces-send-ticket-email") {
    const to = fieldList(params["to"]);
    const cc = fieldList(params["cc"]);
    const bcc = fieldList(params["bcc"]);
    const subject = (params["subject"] as string) ?? "";
    const body = (params["body"] as string) ?? "";
    const lines = ["**Send Email from Ticket**", "", ...approvalFields({
      To: to || "(nobody)", Cc: cc || undefined, Bcc: bcc || undefined, Subject: subject || undefined,
    })];
    lines.push("", ...approvalFields({ Message: body }));
    return finish(lines, ["to", "cc", "bcc", "subject", "body"].filter((key) => fieldList(params[key])));
  }

  if (tool === "spaces-create-bulk-tickets" || tool === "spaces-update-bulk-tickets") {
    const create = tool === "spaces-create-bulk-tickets";
    const tickets = Array.isArray(params["tickets"]) ? params["tickets"] as Array<Record<string, unknown>> : [];
    const lines = [`**${create ? "Create" : "Update"} ${tickets.length} Tickets**`, ``];
    if (options?.channelName) lines.push(`**Channel:** #${options.channelName}`);
    const defaults = approvalFields(params, tickets.length ? ["tickets"] : []);
    if (defaults.length) lines.push("**Defaults for tickets that omit the corresponding field**", ...defaults);
    const heading = create ? "title" : "ticketId";
    tickets.forEach((ticket, index) => {
      const label = String(ticket[heading] ?? (create ? "(untitled)" : "(no id)"));
      lines.push("", ...approvalFields({ [`Ticket-${index + 1}`]: label }));
      const desc = ticket["description"];
      const displayed: string[] = [heading];
      if (typeof desc === "string" && desc) {
        lines.push(...approvalFields({ Description: desc }));
        displayed.push("description");
      }
      lines.push(...approvalFields(ticket, displayed));
    });
    return lines.join("\n");
  }

  if (tool === "spaces-schedule-call") {
    const title = params["title"] as string ?? "Call";
    const startsAt = params["startsAt"] as string ?? "";
    const endsAt = params["endsAt"] as string ?? "";
    const lines = ["**Schedule Call**", "", ...approvalFields({ Title: title })];
    if (startsAt) lines.push(`**Starts:** ${new Date(startsAt).toLocaleString()}`);
    if (endsAt) lines.push(`**Ends:** ${new Date(endsAt).toLocaleString()}`);
    return finish(lines, ["title"]);
  }

  if (tool === "spaces-memory-create") {
    const docType = (params["docType"] as string ?? "fact").toUpperCase();
    const query = params["query"] as string ?? "";
    const tags = params["tags"] as string[] ?? [];
    const lines = ["**Save to Knowledge Base**", ...approvalFields({
      Type: docType, Summary: query || undefined, Tags: tags.length ? tags : undefined,
    })];
    lines.push(``, `_See attached file for full content._`);
    return finish(lines, ["docType", "query", "tags"].filter((key) => fieldList(params[key])));
  }

  if (tool === "create-skill") {
    const name = (params["name"] as string) ?? "";
    const slug = (params["slug"] as string) ?? "";
    const description = (params["description"] as string) ?? "";
    const content = (params["content"] as string) ?? "";
    const lines = ["**Create Skill**", "", ...approvalFields({
      Name: name, Slug: slug || undefined, Description: description || undefined,
    })];
    lines.push("", ...approvalFields({ Content: content }));
    return finish(lines, ["name", "slug", "description", "content"].filter((key) => fieldList(params[key])));
  }

  return [`**${tool}**`, "", ...approvalFields(params)].join("\n");
}

/** The most of a chat note its card shows: the tool refuses a longer note. */
const CHAT_NOTE_CARD_MAX_CHARS = 20_000;

function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return longest;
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
export function writeCardBinding(card: { agentSlug?: unknown; spacesAppId?: unknown; cardId?: unknown; channelId?: unknown; conversationId?: unknown; runConversationId?: unknown }): Record<string, string> {
  const text = (v: unknown): string => (typeof v === "string" ? v : "");
  return {
    agentSlug: text(card.agentSlug),
    spacesAppId: text(card.spacesAppId),
    // A card posted before cards had an id signs the first two only.
    ...(card.cardId ? { cardId: text(card.cardId), channelId: text(card.channelId), conversationId: text(card.conversationId) } : {}),
    ...(card.runConversationId ? { runConversationId: text(card.runConversationId) } : {}),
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
  const runConversationId = id.runConversationId !== id.conversationId && hasSealedText(action.params) ? id.runConversationId : undefined;
  return {
    ...pendingActionPayload,
    signature: signAction({ ...pendingActionPayload, ...writeCardBinding({ ...id, runConversationId, cardId }) }, encodedTerms(action.signature)),
    agentSlug: id.agentSlug,
    cardId,
    ...(id.channelId !== undefined ? { channelId: id.channelId } : {}),
    ...(id.conversationId !== undefined ? { conversationId: id.conversationId } : {}),
    ...(runConversationId ? { runConversationId } : {}),
    pendingSignature: action.signature,
  };
}

export function buildTicketProposalCardFlow(action: WriteCardAction): FlowDefinition | null {
  if (action.tool !== "spaces-create-ticket") return null;
  const rawTitle = action.params["title"];
  const title = typeof rawTitle === "string" ? rawTitle.trim() : "";
  if (!title) return null;
  const priority = action.params["priority"];
  const eta = action.params["eta"];
  const assignedTo = action.params["assignedTo"];
  return buildTicketProposalFlow(
    {
      title,
      ...(TICKET_CARD_PRIORITIES.includes(priority as TicketCardPriority)
        ? { priority: priority as TicketCardPriority }
        : {}),
      ...(typeof eta === "string" && eta ? { eta } : {}),
      ...(typeof assignedTo === "string" && assignedTo ? { assigneeId: assignedTo } : {}),
    },
    action,
  );
}

/** `usedRichCard` tells the Spaces caller whether a flow-schema rejection can
 *  be retried with generic components. */
export async function buildWriteApprovalCardFlow(
  action: WriteCardAction,
  actionDesc: string,
  orgId: string | null | undefined,
): Promise<{ flow: FlowDefinition; usedRichCard: boolean }> {
  const agentUpdate = orgId
    ? await buildAgentUpdateCardFlow(action, orgId).catch((err: unknown) => {
        log.warn(`[write-card] agent update card not built, using the generic card: ${errMsg(err)}`);
        return null;
      })
    : null;
  if (agentUpdate) return { flow: agentUpdate, usedRichCard: true };
  // The ticket card always offers to continue; an agent's own run has no person to continue as.
  const ticket = isAgentRunUser(action.userId) ? null : buildTicketProposalCardFlow(action);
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

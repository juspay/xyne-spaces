import { localHour } from "./schedule.js";

export type Decision = "ignore" | "later" | "text";

export interface LoopFacts {
  kind: string;
  title: string;
  ask: string | null;
  counterpart: string | null;
  deadlineAt: Date | null;
  confidence: number | null;
  nudgeCount: number;
  urgent?: boolean;
}

export interface ThreadFacts {
  subject: string | null;
  summary: string | null;
  importance: number | null;
  lastInboundAt: Date | null;
}

export interface ContactFacts {
  inboundCount: number;
  userReplyCount: number;
  avgReplyMins: number | null;
  weight: number;
}

const HOUR = 60 * 60_000;
const URGENT_DEADLINE_MS = 6 * HOUR;
const MIN_CONFIDENCE = 0.35;

function relative(ms: number): string {
  const abs = Math.abs(ms);
  const value = abs >= 2 * 24 * HOUR ? `${Math.round(abs / (24 * HOUR))} days` : abs >= 2 * HOUR ? `${Math.round(abs / HOUR)} hours` : `${Math.max(1, Math.round(abs / 60_000))} minutes`;
  return ms >= 0 ? `in ${value}` : `${value} ago`;
}

const KIND_TEXT: Record<string, string> = {
  awaiting_user: "someone is waiting for the user's reply",
  awaiting_them: "the user is waiting for someone else's reply",
  deadline: "something must happen by a deadline",
  watch: "a condition the user asked to be told about",
};

export function buildInterruptState(input: {
  loop: LoopFacts;
  thread: ThreadFacts | null;
  contact: ContactFacts | null;
  textsLast24h: number;
  maxPerDay: number;
  timezone: string;
  now: Date;
}): string {
  const { loop, thread, contact, now } = input;
  const lines = [
    `Pending item: ${loop.title}`,
    `Kind: ${KIND_TEXT[loop.kind] ?? loop.kind}`,
  ];
  if (loop.ask) lines.push(`Details: ${loop.ask}`);
  if (loop.counterpart) {
    const history = contact && contact.inboundCount > 0
      ? ` (the user replied to ${contact.userReplyCount} of ${contact.inboundCount} earlier messages from them${contact.avgReplyMins !== null ? `, usually within ${Math.round(contact.avgReplyMins)} minutes` : ""})`
      : "";
    lines.push(`Counterpart: ${loop.counterpart}${history}`);
  }
  if (thread?.subject) lines.push(`Email subject: ${thread.subject}`);
  if (thread?.summary) lines.push(`Summary: ${thread.summary}`);
  if (thread?.lastInboundAt) lines.push(`Last message from them: ${relative(thread.lastInboundAt.getTime() - now.getTime())}`);
  if (loop.deadlineAt) lines.push(`Deadline: ${relative(loop.deadlineAt.getTime() - now.getTime())}`);
  if (thread?.importance !== null && thread?.importance !== undefined) lines.push(`Importance score: ${thread.importance.toFixed(2)}`);
  if (loop.urgent) lines.push("Flagged urgent: very important and needs the user, so it is allowed through quiet hours");
  lines.push(`Already reminded about this: ${loop.nudgeCount} times`);
  lines.push(`Texts sent to the user in the last 24 hours: ${input.textsLast24h} of ${input.maxPerDay} allowed`);
  lines.push(`User's local hour: ${localHour(now, input.timezone)}:00`);
  return lines.join("\n");
}

export function fallbackDecision(input: { loop: LoopFacts; importance: number | null; now: Date }): Decision {
  const { loop, now } = input;
  if (loop.deadlineAt && loop.deadlineAt.getTime() - now.getTime() <= URGENT_DEADLINE_MS) return "text";
  if (loop.kind === "awaiting_user" && (input.importance ?? 0) >= 0.7) return "text";
  return "later";
}

export function finalDecision(input: {
  proposed: Decision;
  loop: LoopFacts;
  laterCount: number;
  maxLater: number;
}): Decision {
  const confidence = input.loop.confidence ?? 0.5;
  if (confidence < MIN_CONFIDENCE && !input.loop.deadlineAt) return "ignore";
  if (input.proposed === "later" && input.laterCount >= input.maxLater) return confidence >= 0.6 ? "text" : "ignore";
  return input.proposed;
}

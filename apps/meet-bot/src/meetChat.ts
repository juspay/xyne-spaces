import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * The meeting's Google Meet chat, as the bot hands it to the transcription agent: each message a
 * LiveKit data message on MEET_CHAT_TOPIC in the call's room, encrypted with a key derived from
 * the call's end-to-end key, so LiveKit relays only ciphertext. The agent
 * (python-agent transcription/meet_chat.py) opens it and stores the chat beside the transcript.
 *
 *   key       HKDF-SHA256(the call key's UTF-8 bytes, no salt, info "xyne-meet-chat:v1"), 32 bytes
 *   envelope  {"v": 1, "n": base64 12-byte nonce, "c": base64 AES-256-GCM ciphertext and tag}
 *   AAD       "xyne-meet-chat:v1|<room name>", so a message can't be replayed into another call
 *   plaintext {"id", "sender", "text", "sentAt" (epoch ms), "own"?: true}
 *
 * The agent's answers to "@xyne" questions come back the same way on MEET_CHAT_REPLY_TOPIC, under
 * the same key with their own label ("xyne-meet-chat-reply:v1|<room name>"), over
 * {"inReplyTo", "to", "text"}; the bot posts them in the meeting's chat.
 */
export const MEET_CHAT_TOPIC = "xyne.meet-chat";
const INFO = "xyne-meet-chat:v1";
export const MEET_CHAT_REPLY_TOPIC = "xyne.meet-chat.reply";
const REPLY_INFO = "xyne-meet-chat-reply:v1";
/** The longest answer the bot posts (the agent sends at most 1500 characters). */
const MAX_REPLY_CHARS = 2000;

/** One chat message as Meet shows it. */
export interface ChatMessage {
  /** Stable for the meeting (Meet's message id when it has one): the agent keeps each once. */
  id: string;
  sender: string;
  text: string;
  /** When it was sent, epoch ms (when the bot saw it, for a message sent while it was there). */
  sentAt: number;
  /** The bot posted it itself (an answer): stored with the chat, never taken for a question. */
  own?: true;
}

/** An answer to post in the meeting's chat. */
export interface ChatReply {
  /** The question's message id. */
  inReplyTo: string;
  /** Who asked (as Meet showed them). */
  to: string;
  text: string;
}

export function meetChatKey(callKey: string): Buffer {
  if (!callKey) throw new Error("No call key: the chat is never sent in clear");
  return Buffer.from(hkdfSync("sha256", Buffer.from(callKey, "utf8"), Buffer.alloc(0), INFO, 32));
}

/** One message as the data message's payload. `nonce` only for tests (fixed vectors). */
export function sealChatMessage(key: Buffer, roomName: string, message: ChatMessage, nonce: Buffer = randomBytes(12)): Uint8Array {
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`${INFO}|${roomName}`, "utf8"));
  const sealed = Buffer.concat([cipher.update(JSON.stringify(message), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return Buffer.from(JSON.stringify({ v: 1, n: nonce.toString("base64"), c: sealed.toString("base64") }), "utf8");
}

/** The agent's answer from its data message, or null when it doesn't open as one for this room. */
export function openChatReply(key: Buffer, roomName: string, payload: Uint8Array): ChatReply | null {
  try {
    const envelope = JSON.parse(Buffer.from(payload).toString("utf8")) as { v?: unknown; n?: unknown; c?: unknown };
    if (envelope.v !== 1 || typeof envelope.n !== "string" || typeof envelope.c !== "string") return null;
    const nonce = Buffer.from(envelope.n, "base64");
    const sealed = Buffer.from(envelope.c, "base64");
    if (nonce.length !== 12 || sealed.length < 16) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(Buffer.from(`${REPLY_INFO}|${roomName}`, "utf8"));
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
    const reply = JSON.parse(plain.toString("utf8")) as Partial<ChatReply>;
    if (typeof reply.inReplyTo !== "string" || typeof reply.text !== "string" || !reply.text.trim()) return null;
    return {
      inReplyTo: reply.inReplyTo.slice(0, 200),
      to: typeof reply.to === "string" ? reply.to.trim().slice(0, 200) : "",
      text: reply.text.trim().slice(0, MAX_REPLY_CHARS),
    };
  } catch {
    return null;
  }
}

/** One answer for `nonce`-fixed tests: as the agent seals it (python transcription/meet_chat.seal_reply). */
export function sealChatReply(key: Buffer, roomName: string, reply: ChatReply, nonce: Buffer = randomBytes(12)): Uint8Array {
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(`${REPLY_INFO}|${roomName}`, "utf8"));
  const sealed = Buffer.concat([cipher.update(JSON.stringify(reply), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return Buffer.from(JSON.stringify({ v: 1, n: nonce.toString("base64"), c: sealed.toString("base64") }), "utf8");
}

/** Meet's chat takes at most this many characters a message. */
export const MEET_MESSAGE_CHARS = 500;

/**
 * The messages that post `reply` in Meet: addressed to who asked, on one line, cut at sentence
 * (or word) ends so each fits a Meet message.
 */
export function replyMessages(reply: ChatReply): string[] {
  const asker = reply.to && reply.to !== "Unknown" ? `@${reply.to} ` : "";
  const text = `${asker}${reply.text.replace(/\s+/g, " ").trim()}`;
  const messages: string[] = [];
  let rest = text;
  while (rest.length > MEET_MESSAGE_CHARS) {
    const window = rest.slice(0, MEET_MESSAGE_CHARS);
    const sentence = Math.max(window.lastIndexOf(". "), window.lastIndexOf("? "), window.lastIndexOf("! "));
    const cut = sentence > MEET_MESSAGE_CHARS / 2 ? sentence + 1 : window.lastIndexOf(" ") > 0 ? window.lastIndexOf(" ") : MEET_MESSAGE_CHARS;
    messages.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) messages.push(rest);
  return messages;
}

/** Spaces and case don't matter: Meet shows what the bot posted with its own spacing. */
export function sameChatText(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return norm(a) === norm(b);
}

/**
 * The answers the bot posted, to know them when Meet shows them in the chat. Meet shows a message
 * the bot sends twice (a copy while it is sent, then the confirmed one, under another id) and
 * with no sender name (it is the bot's own): the first is sent on as the bot's, under its name;
 * later ones are dropped.
 */
export class PostedMessages {
  private posted: { text: string; at: number; seen: boolean }[] = [];

  constructor(private readonly memoryMs: number = 2 * 60_000) {}

  remember(text: string, now: number = Date.now()): void {
    this.posted = this.posted.filter((p) => now - p.at < this.memoryMs).slice(-20);
    this.posted.push({ text, at: now, seen: false });
  }

  /** "own" the first time Meet shows a posted answer, "copy" after, "theirs" for anyone else's. */
  classify(text: string, now: number = Date.now()): "own" | "copy" | "theirs" {
    const match = this.posted.find((p) => now - p.at < this.memoryMs && sameChatText(p.text, text));
    if (!match) return "theirs";
    if (match.seen) return "copy";
    match.seen = true;
    return "own";
  }
}

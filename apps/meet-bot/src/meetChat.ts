import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * The meeting's Google Meet chat, as the bot hands it to the transcription agent: each message a
 * LiveKit data message on MEET_CHAT_TOPIC in the call's room, encrypted with a key derived from
 * the call's end-to-end key, so LiveKit relays only ciphertext. The agent
 * (python-agent transcription/meet_chat.py) opens it and stores the chat beside the transcript.
 *
 *   key       HKDF-SHA256(the call key's UTF-8 bytes, no salt, info "xyne-meet-chat:v1"), 32 bytes
 *   envelope  {"v": 1, "n": base64 12-byte nonce, "c": base64 AES-256-GCM ciphertext and tag}
 *   AAD       "xyne-meet-chat:v1|<room name>", so a message can't be replayed into another call
 *   plaintext {"id", "sender", "text", "sentAt" (epoch ms)}
 */
export const MEET_CHAT_TOPIC = "xyne.meet-chat";
const INFO = "xyne-meet-chat:v1";

/** One chat message as Meet shows it. */
export interface ChatMessage {
  /** Stable for the meeting (Meet's message id when it has one): the agent keeps each once. */
  id: string;
  sender: string;
  text: string;
  /** When it was sent, epoch ms (when the bot saw it, for a message sent while it was there). */
  sentAt: number;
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

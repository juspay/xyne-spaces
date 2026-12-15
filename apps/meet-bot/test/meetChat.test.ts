import { createDecipheriv } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MEET_MESSAGE_CHARS,
  PostedMessages,
  meetChatKey,
  openChatReply,
  replyMessages,
  sameChatText,
  sealChatMessage,
} from "../src/meetChat.js";

// The same bytes are opened by the transcription agent's test (python-agent tests/test_meet_chat.py).
const VECTOR =
  '{"v":1,"n":"AAECAwQFBgcICQoL","c":"eKs79c6a+hbzKn6sJx8lhu704ANoJVlpcWePUXEtXQGM+4+Oswxx7ChTKkC6fn47uOE0M/g8U' +
  'lkU5U7yt2E7WuzYldtly/4x5Ds+ZpQwONiN6MGTDzwJMUiIMrjPlBZxx3TvzV83R4o="}';
const MESSAGE = { id: "m-1", sender: "Ana Gomez", text: "hello https://x.io ✓", sentAt: 1765800000123 };

describe("the Meet chat's data messages", () => {
  it("seal exactly as the agent opens them", () => {
    const sealed = sealChatMessage(meetChatKey("test-call-key"), "room-abc", MESSAGE, Buffer.from("000102030405060708090a0b", "hex"));
    expect(Buffer.from(sealed).toString("utf8")).toBe(VECTOR);
  });

  it("use a fresh nonce for each message, bound to the room", () => {
    const key = meetChatKey("test-call-key");
    const a = JSON.parse(Buffer.from(sealChatMessage(key, "room-abc", MESSAGE)).toString("utf8"));
    const b = JSON.parse(Buffer.from(sealChatMessage(key, "room-abc", MESSAGE)).toString("utf8"));
    expect(a.n).not.toBe(b.n);
    const raw = Buffer.from(a.c, "base64");
    const open = (room: string) => {
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(a.n, "base64"));
      decipher.setAAD(Buffer.from(`xyne-meet-chat:v1|${room}`));
      decipher.setAuthTag(raw.subarray(raw.length - 16));
      return Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]).toString("utf8");
    };
    expect(JSON.parse(open("room-abc"))).toEqual(MESSAGE);
    expect(() => open("room-other")).toThrow();
  });

  it("are never sent without a call key", () => {
    expect(() => meetChatKey("")).toThrow();
  });
});

// Sealed by the transcription agent (python-agent tests/test_meet_chat_answers.py pins the same bytes).
const REPLY_VECTOR =
  '{"v": 1, "n": "AAECAwQFBgcICQoL", "c": "eKs7/77FqBenTzOiP0xihaegsA1yJWxoMn3oHF0mRgGM+dmfrgAn9DAbbXW5ZH4jpfYvJaYzDU1b4gGQe9/' +
  'VQwmQorC0yFmXh5pHeHTJXQ=="}';

describe("the agent's answers", () => {
  const key = meetChatKey("test-call-key");
  const vector = Buffer.from(REPLY_VECTOR, "utf8");

  it("open exactly as the agent seals them", () => {
    expect(openChatReply(key, "room-abc", vector)).toEqual({ inReplyTo: "m-1", to: "Ana", text: "You picked plan B." });
  });

  it("open for this room only, never as a chat message, never with another key", () => {
    expect(openChatReply(key, "room-other", vector)).toBeNull();
    expect(openChatReply(meetChatKey("other-key"), "room-abc", vector)).toBeNull();
    const message = sealChatMessage(key, "room-abc", { id: "m-1", sender: "Ana", text: "@xyne hi", sentAt: 1 });
    expect(openChatReply(key, "room-abc", message)).toBeNull();
    expect(openChatReply(key, "room-abc", Buffer.from("not json"))).toBeNull();
  });

  it("post as messages that fit Meet, addressed to who asked, cut at sentence ends", () => {
    expect(replyMessages({ inReplyTo: "m", to: "Ana", text: "Plan B.\n\nShip Friday." })).toEqual(["@Ana Plan B. Ship Friday."]);
    expect(replyMessages({ inReplyTo: "m", to: "Unknown", text: "Plan B." })).toEqual(["Plan B."]);
    const long = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`).join(" ");
    const parts = replyMessages({ inReplyTo: "m", to: "Ana", text: long });
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(MEET_MESSAGE_CHARS);
      expect(part.endsWith(".")).toBe(true);
    }
    expect(parts.join(" ")).toBe(`@Ana ${long}`);
  });

  it("are known when Meet shows them back, whatever the spacing", () => {
    expect(sameChatText("@Ana  Plan B.", "@ana plan b.\n")).toBe(true);
    expect(sameChatText("@Ana Plan B.", "@Ana Plan C.")).toBe(false);
  });
});

describe("the answers the bot posted", () => {
  it("are sent on once, as the bot's, however many times Meet shows them", () => {
    const posted = new PostedMessages();
    posted.remember("@Ana Plan B.", 1000);
    expect(posted.classify("@Ana Plan B.", 1500)).toBe("own");
    expect(posted.classify("@Ana  Plan B.", 1800)).toBe("copy");
    expect(posted.classify("@xyne what did we pick?", 1900)).toBe("theirs");
  });

  it("are forgotten after a while: the same words later are someone else's", () => {
    const posted = new PostedMessages(60_000);
    posted.remember("ok", 0);
    expect(posted.classify("ok", 61_000)).toBe("theirs");
  });
});

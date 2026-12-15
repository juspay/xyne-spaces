import { createDecipheriv } from "node:crypto";
import { describe, expect, it } from "vitest";
import { meetChatKey, sealChatMessage } from "../src/meetChat.js";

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

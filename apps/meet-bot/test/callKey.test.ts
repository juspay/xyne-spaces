import { describe, expect, it } from "vitest";
import { CallKeyError, oneTimeKey, openCallKey, parseClientKey, parseServerKeys, transitKey } from "../src/callKey.js";
import { e2eeOptions } from "../src/livekitPublisher.js";
import { sealLikeBackend, transitFixture } from "./callKeyFixtures.js";

describe("the call key", () => {
  it("opens a derived key sealed to this request's one-time key, for this room only", () => {
    const oneTime = oneTimeKey();
    const sealedKey = sealLikeBackend("room-1", "derived-key", oneTime.publicKey);
    expect(openCallKey({ encrypted: true, sealedKey }, "room-1", oneTime.privateKey, null)).toBe("derived-key");
    // The room name is the AAD: a key sealed for another call doesn't open.
    expect(() => openCallKey({ encrypted: true, sealedKey }, "room-2", oneTime.privateKey, null)).toThrow(CallKeyError);
    // Nor with another request's one-time key.
    expect(() => openCallKey({ encrypted: true, sealedKey }, "room-1", oneTimeKey().privateKey, null)).toThrow(CallKeyError);
  });

  it("opens a key the encryption service encrypted to the bot's transit key", () => {
    const fixture = transitFixture();
    const transit = transitKey(fixture.clientKey, fixture.serverKeys);
    expect(transit.version).toBe(7);
    const encryptedKey = fixture.encrypt(JSON.stringify({ callId: "room-1", key: "service-key" }));
    expect(openCallKey({ encrypted: true, encryptedKey }, "room-1", oneTimeKey().privateKey, transit)).toBe("service-key");
    // A key relayed for another call is refused.
    expect(() => openCallKey({ encrypted: true, encryptedKey }, "room-2", oneTimeKey().privateKey, transit)).toThrow(/another call/);
    // Without a transit key it can't be opened, and it isn't silently skipped.
    expect(() => openCallKey({ encrypted: true, encryptedKey }, "room-1", oneTimeKey().privateKey, null)).toThrow(/not configured/);
    // Another bot key doesn't open it.
    const other = transitFixture();
    expect(() => transitKey(other.clientKey, fixture.serverKeys).open(encryptedKey)).toThrow(/does not open/);
  });

  it("refuses an answer without a key, so nothing is ever published in clear", () => {
    const { privateKey } = oneTimeKey();
    expect(() => openCallKey({}, "room-1", privateKey, null)).toThrow(/not end-to-end encrypted/);
    expect(() => openCallKey({ encrypted: false }, "room-1", privateKey, null)).toThrow(CallKeyError);
    expect(() => openCallKey({ encrypted: true }, "room-1", privateKey, null)).toThrow(/no call key/);
    expect(() => e2eeOptions("")).toThrow(/never publishes in clear/);
  });

  it("uses the call key as every other participant does: its UTF-8 bytes, no ratcheting", () => {
    const options = e2eeOptions("abc");
    expect(Buffer.from(options.keyProviderOptions.sharedKey!).toString("utf8")).toBe("abc");
    expect(options.keyProviderOptions.ratchetWindowSize).toBe(0);
    // Fields the FFI requires though rtc-node's types leave them out: connect fails without them.
    expect(options.keyProviderOptions).toMatchObject({ keyRingSize: 16, keyDerivationFunction: 0, failureTolerance: -1 });
  });

  it("checks the transit key settings and never echoes the key in errors", () => {
    const secret = "1:" + "ab".repeat(32);
    expect(parseClientKey(secret).version).toBe(1);
    try {
      parseClientKey("0:" + "ab".repeat(32));
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain("abab");
    }
    expect(() => parseClientKey("1:xyz")).toThrow(CallKeyError);
    expect(() => parseServerKeys("1:AAAA")).toThrow(CallKeyError);
    expect(() => parseServerKeys("")).toThrow(/empty/);
    expect(parseServerKeys(transitFixture(3).serverKeys).has(3)).toBe(true);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const found = { folder: null as unknown, picked: undefined as unknown, usual: undefined as unknown };
vi.mock("../repositories/index.js", () => ({
  chatMessageRepository: { latestLocalFolderContext: async () => found.folder },
  userAgentConfigRepository: { findByUserAndAgent: async () => null },
}));
vi.mock("./local-harness.js", () => ({
  resolveLocalHarnessTarget: async () => found.usual,
  resolveLocalHarnessTargetForProvider: async () => found.picked,
}));
const { textShouldBeSealed, turnRunsOnDevice } = await import("./turn-text.js");

const turn = { userId: "u", orgId: "o", agentSlug: "helper", agentConfig: {}, conversationId: "chat-1" };
const device = { provider: "codex-cli", device: {} };
beforeEach(() => Object.assign(found, { folder: null, picked: undefined, usual: undefined }));

describe("turnRunsOnDevice", () => {
  it("is false for a server turn, and for a local model whose device is offline", async () => {
    expect(await turnRunsOnDevice(turn)).toBe(false);
    expect(await turnRunsOnDevice({ ...turn, localProvider: "local-harness:codex-cli" })).toBe(false);
  });

  it("is true for a picked local model, a default one, and a chat with a local folder", async () => {
    found.picked = device;
    expect(await turnRunsOnDevice(turn)).toBe(false);
    expect(await turnRunsOnDevice({ ...turn, localProvider: "local-harness:codex-cli" })).toBe(true);
    Object.assign(found, { picked: undefined, usual: device });
    expect(await turnRunsOnDevice(turn)).toBe(true);
    Object.assign(found, { usual: undefined, folder: { type: "local-folder" } });
    expect(await turnRunsOnDevice(turn)).toBe(true);
  });
});

describe("textShouldBeSealed", () => {
  const asks = (more: Record<string, unknown> = {}) => textShouldBeSealed({ ...turn, text: "summarise this", signed: true, ...more });

  it("is true for a question a browser signed as text", async () => {
    for (const text of ["summarise this", "/design a poster", "please /stop", "/Users/me/a.txt"]) expect(await asks({ text })).toBe(true);
  });

  it("is false for the turns browsers send as text", async () => {
    for (const more of [{ text: "/stop" }, { text: " " }, { agentSlug: "cmdk-answer" }, { signed: false }]) {
      expect(await asks(more)).toBe(false);
    }
    found.usual = device;
    expect(await asks()).toBe(false);
  });
});

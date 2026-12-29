import { beforeEach, describe, expect, it, vi } from "vitest";
import { SpacesApiError } from "xyne-claw-shared/mcp/xyne-spaces-client";

const store = vi.hoisted(() => new Map<string, string>());
const calls = vi.hoisted(() => [] as Array<{ path: string; body: Record<string, unknown> }>);
const spaces = vi.hoisted(() => ({ updateStatus: 200 as number }));
const install = vi.hoisted(() => ({ present: true }));

vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string, ...args: unknown[]) => {
        if (args.includes("NX") && store.has(k)) return null;
        store.set(k, v);
        return "OK";
      },
      del: async (k: string) => (store.delete(k) ? 1 : 0),
    }),
  },
}));

vi.mock("../db.js", () => ({
  prisma: {
    agentSpacesInstall: {
      findFirst: async () =>
        install.present
          ? { agent: { id: "agent-1", slug: "brain-builder", orgId: "org-1", name: "Brain", spacesAppId: "app-1", config: {} } }
          : null,
    },
  },
}));

vi.mock("./spaces-bot.js", () => ({
  getAgentBotAuth: async () => (install.present ? { token: "t", botUserId: "bot-1", appId: "app-1", workspaceId: "ws-1" } : null),
}));

vi.mock("../surfaces/spaces/client.js", () => {
  const answer = async (path: string, body: Record<string, unknown>) => {
    calls.push({ path, body });
    if (path === "/channel/openDm") return { channelId: "dm-1" };
    if (path === "chat/postMessage") return { messageId: "msg-1", conversationId: "conv-1", channelId: "dm-1" };
    if (path === "chat/updateMessage") {
      if (spaces.updateStatus !== 200) throw new SpacesApiError(spaces.updateStatus, "nope");
      return { messageId: body["messageId"] };
    }
    throw new Error(`unexpected ${path}`);
  };
  return { spacesAppFetch: answer, spacesBot: (route: string, input: { body: Record<string, unknown> }) => answer(route, input.body) };
});

vi.mock("../routes/mcp.js", () => ({
  signAction: (a: Record<string, unknown>) => `sig:${JSON.stringify(a)}`,
  verifyActionSignature: (a: Record<string, unknown>, s: string) => s === `sig:${JSON.stringify(a)}`,
}));

import { brainBuildActionPayload, checkBrainBuildClick, upsertBrainCard } from "./brain-card.js";
import { readNote } from "./session-note.js";

const CARD = "sealed:brain-card:ws-1:su-1";

type Flow = { components: Array<{ type: string; props?: Record<string, unknown> }>; data: Record<string, unknown> };
const flowOf = (body: Record<string, unknown>) => (body["flow"] ?? body["flowJSON"]) as Flow;
const hasButton = (f: Flow) => f.components.some((c) => c.type === "button");
const text = (f: Flow) => f.components.filter((c) => c.type === "text").map((c) => String(c.props?.["content"])).join(" ");

const person = { spacesUserId: "su-1", workspaceId: "ws-1" };

describe("upsertBrainCard", () => {
  beforeEach(() => {
    store.clear();
    calls.length = 0;
    spaces.updateStatus = 200;
    install.present = true;
  });

  it("posts the first card in the person's DM, then signs it and adds Build all", async () => {
    const r = await upsertBrainCard({ ...person, calls: 3, files: 2, countedAt: 10 });
    expect(r).toEqual({ status: "posted", messageId: "msg-1" });
    expect(calls.map((c) => c.path)).toEqual(["/channel/openDm", "chat/postMessage", "chat/updateMessage"]);
    expect(calls[0]!.body).toMatchObject({ targetUserId: "su-1", workspaceId: "ws-1" });
    const first = flowOf(calls[1]!.body);
    expect(hasButton(first)).toBe(false);
    expect(text(first)).toContain("3 calls and 2 files are waiting for your brain");
    const signed = flowOf(calls[2]!.body);
    expect(hasButton(signed)).toBe(true);
    const binding = { ownerUserId: "su-1", workspaceId: "ws-1", channelId: "dm-1", conversationId: "conv-1" };
    expect(signed.data).toMatchObject({ actionType: "brain-build", ...binding });
    expect(signed.data["signature"]).toBe(`sig:${JSON.stringify(brainBuildActionPayload(binding))}`);
    expect(readNote(CARD, store.get(CARD))).toMatchObject({ messageId: "msg-1", conversationId: "conv-1", countedAt: 10 });
  });

  it("shows a file's name as plain text: never a link, a mention or formatting", async () => {
    await upsertBrainCard({ ...person, calls: 0, files: 1 });
    const shown = async (name: string) => {
      await upsertBrainCard({ ...person, calls: 0, files: 1, building: [{ name, state: "building" }] });
      return text(flowOf(calls.at(-1)!.body)).split("\n").find((line) => line.startsWith("⏳ "))?.slice(2);
    };
    for (const name of ["[Click](https://evil.example)", "<userid:u-1>", "**b** *b* ~s~ `c`", "_it_ my__file__name", ":wave: &lt;userid:u-1&gt;"]) {
      expect(await shown(name), name).toMatch(/^(?!.*([<>*~`]|\]\(|:\/\/|:\w+:|&\w+;|[\s_]_)|_).+$/);
    }
    for (const name of ["2026-06-17_canvas-data/transcript.txt", "Call · 16 Dec 14:00", "Q&A (final) [v2].md"]) expect(await shown(name)).toBe(name);
  });

  it("updates the same message afterwards, and says up to date with no button at zero", async () => {
    await upsertBrainCard({ ...person, calls: 1, files: 0, countedAt: 10 });
    calls.length = 0;
    const r = await upsertBrainCard({ ...person, calls: 0, files: 0, countedAt: 20 });
    expect(r).toEqual({ status: "updated", messageId: "msg-1" });
    expect(calls.map((c) => c.path)).toEqual(["chat/updateMessage"]);
    const flow = flowOf(calls[0]!.body);
    expect(hasButton(flow)).toBe(false);
    expect(text(flow)).toContain("Your brain is up to date");
  });

  it("ignores counts older than the ones the card shows", async () => {
    await upsertBrainCard({ ...person, calls: 1, files: 0, countedAt: 20 });
    calls.length = 0;
    expect(await upsertBrainCard({ ...person, calls: 5, files: 0, countedAt: 10 })).toEqual({ status: "stale" });
    expect(calls).toEqual([]);
  });

  it("posts a new card when the old message is gone", async () => {
    await upsertBrainCard({ ...person, calls: 1, files: 0 });
    calls.length = 0;
    spaces.updateStatus = 404;
    const r = await upsertBrainCard({ ...person, calls: 2, files: 0 });
    expect(r.status).toBe("posted");
    expect(calls.map((c) => c.path)).toEqual(["chat/updateMessage", "/channel/openDm", "chat/postMessage", "chat/updateMessage"]);
  });

  it("posts nothing when there is no card and nothing waits", async () => {
    expect(await upsertBrainCard({ ...person, calls: 0, files: 0 })).toEqual({ status: "nothing-waiting" });
    expect(calls).toEqual([]);
  });

  it("does nothing when the Brain agent isn't added to the workspace", async () => {
    install.present = false;
    expect(await upsertBrainCard({ ...person, calls: 1, files: 1 })).toEqual({ status: "no-agent" });
    expect(calls).toEqual([]);
  });
});

describe("checkBrainBuildClick", () => {
  const binding = { ownerUserId: "su-1", workspaceId: "ws-1", channelId: "dm-1", conversationId: "conv-1" };
  const data = { actionType: "brain-build", ...binding, signature: `sig:${JSON.stringify(brainBuildActionPayload(binding))}` };
  const click = { actionId: "brain-build-run", rawCallerUserId: "su-1", workspaceId: "ws-1" };

  it("accepts the owner's click in the card's workspace", async () => {
    expect(await checkBrainBuildClick(data, click)).toEqual({ ok: true, binding });
  });

  it("refuses anyone but the owner", async () => {
    expect(await checkBrainBuildClick(data, { ...click, rawCallerUserId: "su-2" })).toMatchObject({ ok: false, status: 403 });
    expect(await checkBrainBuildClick(data, { ...click, rawCallerUserId: null })).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses a click from another workspace, or with no verified workspace", async () => {
    expect(await checkBrainBuildClick(data, { ...click, workspaceId: "ws-2" })).toMatchObject({ ok: false, status: 403 });
    expect(await checkBrainBuildClick(data, { ...click, workspaceId: undefined })).toMatchObject({ ok: false, status: 403 });
  });

  it("refuses a card whose bound fields were changed", async () => {
    expect(await checkBrainBuildClick({ ...data, ownerUserId: "su-2" }, { ...click, rawCallerUserId: "su-2" })).toMatchObject({ ok: false, status: 422 });
    expect(await checkBrainBuildClick({ ...data, conversationId: "conv-2" }, click)).toMatchObject({ ok: false, status: 422 });
  });

  it("refuses an unsigned card and other actions", async () => {
    const { signature: _s, ...unsigned } = data;
    expect(await checkBrainBuildClick(unsigned, click)).toMatchObject({ ok: false, status: 400 });
    expect(await checkBrainBuildClick(data, { ...click, actionId: "other" })).toMatchObject({ ok: false, status: 400 });
  });
});

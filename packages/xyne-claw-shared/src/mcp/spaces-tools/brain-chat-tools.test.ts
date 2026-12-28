import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
let answer: unknown = { sourceId: "s_0123456789ab", created: true };
vi.mock("./brain-tools.js", async (original) => ({
  ...(({ fileText }) => ({ fileText }))(await original<typeof import("./brain-tools.js")>()),
  brainFetch: async (path: string, body: Record<string, unknown>) => {
    calls.push({ path, body });
    if (answer instanceof Error) throw answer;
    return answer;
  },
}));
vi.mock("../xyne-spaces-client.js", () => ({ spacesFetch: vi.fn() }));

import { SPACES_BRAIN_CHAT_TOOL_NAMES, spacesMcpToolNames } from "../spaces-tool-names.js";
import { xyneSpacesAdapter } from "../connectors/adapters/xyne-spaces.js";
import { spacesBrainAddChatNote } from "./brain-chat-tools.js";

const ctx = { userId: "u1" } as never;
const text = (out: Awaited<ReturnType<typeof spacesBrainAddChatNote.handler>>) => out.content.map((c) => ("text" in c ? c.text : "")).join("");

describe("spaces-brain-add-chat-note", () => {
  beforeEach(() => {
    calls.length = 0;
    answer = { sourceId: "s_0123456789ab", created: true };
    vi.useFakeTimers({ now: new Date("2026-12-23T09:15:00.000Z") });
  });
  afterEach(() => vi.useRealTimers());

  it("sends the note as a source file: a dated name with no title in it, the text as a file (base64)", async () => {
    const out = await spacesBrainAddChatNote.handler({ title: "Checkout retries", note: "- Asha K owns the retry change (the user said)." }, ctx);
    expect(out.isError).toBeFalsy();
    expect(text(out)).toContain("s_0123456789ab");
    expect(calls).toHaveLength(1);
    const { path, body } = calls[0]!;
    expect(path).toBe("/source/chat");
    expect(body["fileName"]).toMatch(/^2026-12-23 chat-[0-9a-f]{8}\.md$/);
    expect(Buffer.from(String(body["file"]), "base64").toString("utf8")).toBe(
      "# Checkout retries\n\nSaved from an Ask AI chat on 2026-12-23 09:15 UTC, with the person's approval.\n\n- Asha K owns the retry change (the user said).\n",
    );
  });

  it("says so when the same note is already there", async () => {
    answer = { sourceId: "s_0123456789ab", created: false };
    const out = await spacesBrainAddChatNote.handler({ title: "Checkout retries", note: "- a fact" }, ctx);
    expect(text(out)).toContain("already in the user's brain");
  });

  it("refuses an empty or untitled note without calling Spaces", async () => {
    for (const args of [{ title: "", note: "- a fact" }, { title: "A title", note: " " }, { title: "two\nlines", note: "- a fact" }]) {
      const out = await spacesBrainAddChatNote.handler(args, ctx);
      expect(out.isError).toBe(true);
    }
    expect(calls).toHaveLength(0);
  });

  it("reports a refusal from Spaces as an error", async () => {
    answer = new Error("Forbidden");
    const out = await spacesBrainAddChatNote.handler({ title: "Checkout retries", note: "- a fact" }, ctx);
    expect(out.isError).toBe(true);
    expect(text(out)).toContain("Forbidden");
  });

  it("is listed only with brain search and brain write on, and asks for approval", () => {
    expect(spacesMcpToolNames(true, true)).toEqual(expect.arrayContaining([...SPACES_BRAIN_CHAT_TOOL_NAMES]));
    expect(spacesMcpToolNames(true, false)).not.toContain(SPACES_BRAIN_CHAT_TOOL_NAMES[0]);
    expect(spacesMcpToolNames(false, true)).not.toContain(SPACES_BRAIN_CHAT_TOOL_NAMES[0]);
    expect(xyneSpacesAdapter.readTools).not.toContain("spaces-brain-add-chat-note");
    expect(xyneSpacesAdapter.selfScopedWrites ?? []).not.toContain("spaces-brain-add-chat-note");
    expect(xyneSpacesAdapter.writeTools).toContain("spaces-brain-add-chat-note");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();
/** When set, the next spacesFetch fails with it (outside the spy, which would report the rejection itself). */
let refusal: Error | undefined;
/** When set, the call after the next one fails with it (the titles call after a page read). */
let refusalOnSecondCall: Error | undefined;
let calls = 0;
vi.mock("../xyne-spaces-client.js", () => ({
  spacesFetch: async (...a: unknown[]) => {
    if (refusal) throw refusal;
    calls++;
    if (refusalOnSecondCall && calls === 2) {
      const e = refusalOnSecondCall;
      refusalOnSecondCall = undefined;
      throw e;
    }
    return fetchMock(...a);
  },
}));

const { compactBody, linksOf, pageText, sourceLines, spacesBrainFolders, spacesBrainReadPage, spacesBrainReadSource, spacesBrainSearch } = await import("./brain-tools.js");

const ctx = { userId: "U1", authMode: "user" as const };
const text = (r: { content: Array<{ text: string }> }) => r.content.map((c) => c.text).join("\n");

describe("formatting", () => {
  it("keeps the newest generated entries and says how many were left out", () => {
    const items = Array.from({ length: 15 }, (_, i) => `- 2026-01-${String(i + 1).padStart(2, "0")} [[e${i}|Event ${i}]] — summary ${i}`);
    const body = ["Prose [a][1].", "[1]: [[x|X]]", "<!-- generated -->", "## Timeline", ...items, "<!-- /generated -->"].join("\n");
    const out = compactBody(body, false);
    expect(out).toContain("Prose [a][1].");
    expect(out).not.toContain("[1]: [[x|X]]");
    expect(out).toContain("Event 0 (e0)");
    expect(out).not.toContain("summary 0");
    expect(out).toContain("… 3 older not shown");
    expect(compactBody(body, true)).toContain("summary 14");
  });

  it("always shows that a list leaves older ones out, and never promises them all", () => {
    const items = Array.from({ length: 20 }, (_, i) => `- 2026-01-01 [[e${i}|Event ${i}]] — summary ${i}`);
    const body = ["<!-- generated -->", "## Timeline", ...items, "- … more than 950 older events — search the brain by date to see them", "<!-- /generated -->"].join("\n");
    const out = compactBody(body, false);
    expect(out).toContain("… 8 older not shown (spaces-brain-read-page with full=true lists them)");
    expect(out).toContain("- … more than 950 older events");
    expect(out).not.toContain("lists all");
    expect(compactBody(body, true)).toContain("- … more than 950 older events");
  });

  it("shows the generated sections after the prose, before the definitions that end it", () => {
    const body = ["Prose [a][1].[^1]", "", "[1]: [[x|X]]", "[^1]: s_0123456789ab · 2026-12-01"].join("\n");
    const generated = "<!-- generated: do not edit -->\n## Timeline\n- 2026-12-01 [[e|E]]\n<!-- /generated -->";
    expect(pageText({ body, generated })).toBe(
      ["Prose [a][1].[^1]", "", generated, "", "[1]: [[x|X]]", "[^1]: s_0123456789ab · 2026-12-01"].join("\n"),
    );
    expect(pageText({ body })).toBe(body);
    // A body indexed with its sections still in it is not given them twice.
    expect(pageText({ body: `P\n\n${generated}`, generated })).toBe(`P\n\n${generated}`);
    // Sections that could not be built are named as missing, never shown as none.
    expect(pageText({ body: "P", generatedFailed: true })).toMatch(/^P\n\n\(This page's Timeline.*missing here, not empty/);
  });

  it("reads the link map plain or as the JSON it arrives as behind the gateway", () => {
    expect(linksOf({ "1": "a" })).toEqual({ "1": "a" });
    expect(linksOf('{"1":"a"}')).toEqual({ "1": "a" });
    expect(linksOf("not json")).toEqual({});
    expect(linksOf(undefined)).toEqual({});
  });

  it("numbers a source's lines, joining chunks of one span and dropping their headers", () => {
    const chunks = [
      { text: "Title > A\n\nline1\nline2\n", span: "L1-3" },
      { text: "Title > A\n\nline3", span: "L1-3" },
      { text: "Title > B\n\nline4\nline5", span: "L4-5" },
    ];
    expect(sourceLines({ chunks, from: 2, to: 4 })).toEqual(["L2: line2", "L3: line3", "L4: line4"]);
  });
});

describe("tools", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    refusal = undefined;
    refusalOnSecondCall = undefined;
    calls = 0;
  });

  it("searches with keywords and meaning, lists pages, opens the top ones and shows passages", async () => {
    fetchMock.mockResolvedValueOnce({
      success: true,
      folderId: null,
      totalCount: 9,
      pages: [
        { docId: "zero-sync", title: "Zero sync", pageType: "thing", kind: "component", oneLiner: "The sync engine.", status: "draft" },
        { docId: "old", title: "Old", pageType: "event", date: Date.UTC(2026, 0, 2), oneLiner: "x" },
      ],
      sources: [{ sourceId: "s_0123456789ab", title: "Call", chunks: [{ text: "Call > Intro\n\nwe replaced zero", span: "L4-9" }] }],
      opened: [{ page: { docId: "zero-sync", title: "Zero sync", body: "Body.", links: '{"1":"old"}', pageType: "thing" }, linkedFrom: [{ docId: "a", title: "A" }], linkedFromTotal: 3 }],
    });
    // The opened page's references are named in one titles call.
    fetchMock.mockResolvedValueOnce({ success: true, pages: [{ docId: "old", title: "Old" }] });
    const out = text(await spacesBrainSearch.handler({ keywords: "Zero", meaning: "why zero was replaced", seen: ["old", "bad id!"] }, ctx));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/vespaSearch/claw/brain/search",
      { method: "POST", body: JSON.stringify({ keywords: "Zero", meaning: "why zero was replaced", seen: ["old"] }) },
      undefined,
      { sessionFallback: false },
    );
    expect(out).toContain("- zero-sync — Zero sync (thing/component, unreviewed): opened below");
    expect(out).toContain("- old (already read)");
    expect(out).toContain("(more pages: call again with offset=2)");
    expect(out).toContain("[s_0123456789ab L4-9]:\nwe replaced zero");
    expect(out).toContain("=== Opened page: zero-sync ===");
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/vespaSearch/claw/brain/titles",
      { method: "POST", body: JSON.stringify({ docIds: ["old"] }) },
      undefined,
      { sessionFallback: false },
    );
    expect(out).toContain("Links: [1] Old (old)");
    expect(out).toContain("Linked from: A (a) (+2 more)");
  });

  it("holds a citation token only where it cites a listed page or passage", async () => {
    const mark = "[clf-__TOOL_CALL_ID__#7]";
    fetchMock.mockResolvedValueOnce({
      totalCount: 1,
      pages: [{ docId: "p1", title: `Plan ${mark}`, oneLiner: mark }],
      sources: [{ sourceId: "s_0123456789ab", title: mark, chunks: [{ text: `h\n\nwe agreed ${mark}`, span: "L4-9" }] }],
      opened: [],
    });
    const out = text(await spacesBrainSearch.handler({ keywords: "plan" }, ctx));
    expect(out).toContain("we agreed");
    expect(out).not.toMatch(/__TOOL_CALL_ID__|\[clf-/);
  });

  it("cites the pages, passages and footnote sources of the user's own brain as KB files", async () => {
    const kb = (id: string, fileName: string) => ({ collectionItemId: id, collectionId: "root", folderId: "fd", fileName, url: `/W/knowledge-base/_/U1/root/fd/${id}` });
    fetchMock.mockResolvedValueOnce({
      success: true,
      folderId: null,
      totalCount: 2,
      pages: [
        { docId: "p_1", title: "Zero sync", pageType: "thing", oneLiner: "o", kb: kb("item-p1", "zero-sync.md") },
        { docId: "p_2", title: "Channel page", pageType: "thing", oneLiner: "no kb" },
      ],
      sources: [{ sourceId: "s_0123456789ab", title: "Standup", chunks: [{ text: "h\n\nwe replaced zero", span: "L4-9" }], kb: kb("item-s1", "2026-12-01 Standup.md") }],
      opened: [
        {
          page: { docId: "p_1", title: "Zero sync", body: "Fact.[^1]\n\n[^1]: s_0123456789ab · 2026-12-01\n[^2]: s_ba9876543210 · 2026-12-02", generated: "<!-- generated: do not edit -->\n## Timeline\n- 2026-12-01 [[e|E]]\n<!-- /generated -->", pageType: "thing", kb: kb("item-p1", "zero-sync.md") },
          linkedFrom: [],
          linkedFromTotal: 0,
          sourceLinks: { s_0123456789ab: kb("item-s1", "2026-12-01 Standup.md"), s_ba9876543210: kb("item-s2", "notes.md") },
        },
      ],
    });
    const r = await spacesBrainSearch.handler({ keywords: "Zero", meaning: "zero" }, ctx);
    const out = text(r);
    expect(out).toContain("- p_1 — Zero sync (thing, unreviewed) [clf-__TOOL_CALL_ID__#1]: opened below");
    expect(out).toContain("- p_2 — Channel page (thing, unreviewed): no kb");
    expect(out).toContain("- Standup [s_0123456789ab L4-9] [clf-__TOOL_CALL_ID__#2]:");
    // The opened page is the listed one (same number); its footnotes cite their sources.
    expect(out).toContain("# Zero sync (thing, unreviewed) [clf-__TOOL_CALL_ID__#1]");
    expect(out).toContain("[^1]: s_0123456789ab · 2026-12-01 [clf-__TOOL_CALL_ID__#2]");
    expect(out).toContain("[^2]: s_ba9876543210 · 2026-12-02 [clf-__TOOL_CALL_ID__#3]");
    // Generated sections come after the prose, before the footnotes.
    expect(out.indexOf("## Timeline")).toBeGreaterThan(out.indexOf("Fact."));
    expect(out.indexOf("## Timeline")).toBeLessThan(out.indexOf("[^1]: s_0123456789ab"));
    expect(r._meta?.["citations"]).toEqual([
      { kind: "collection-item", collectionItemId: "item-p1", collectionId: "root", fileName: "zero-sync.md", label: "Zero sync", url: "/W/knowledge-base/_/U1/root/fd/item-p1", chunkIndex: 1 },
      { kind: "collection-item", collectionItemId: "item-s1", collectionId: "root", fileName: "2026-12-01 Standup.md", label: "Standup", url: "/W/knowledge-base/_/U1/root/fd/item-s1", chunkIndex: 2 },
      { kind: "collection-item", collectionItemId: "item-s2", collectionId: "root", fileName: "notes.md", label: "notes.md", url: "/W/knowledge-base/_/U1/root/fd/item-s2", chunkIndex: 3 },
    ]);
  });

  it("cites a page read and a source read, and nothing without a KB location", async () => {
    const kb = { collectionItemId: "item-s1", collectionId: "root", fileName: "call.md", url: "/W/knowledge-base/_/U1/root/fd/item-s1" };
    fetchMock.mockResolvedValueOnce({ source: { sourceId: "s_0123456789ab", title: "Call", kb }, chunks: [], from: 1, to: 1, total: 1 });
    const source = await spacesBrainReadSource.handler({ sourceId: "s_0123456789ab" }, ctx);
    expect(text(source).split("\n")[0]).toBe("# Call [clf-__TOOL_CALL_ID__#1]");
    expect(source._meta?.["citations"]).toEqual([{ kind: "collection-item", collectionItemId: "item-s1", collectionId: "root", fileName: "call.md", label: "Call", url: kb.url, chunkIndex: 1 }]);

    fetchMock.mockResolvedValueOnce({
      page: { docId: "p_1", title: "P", body: "B.[^1]\n\n[^1]: s_0123456789ab · 2026-12-01", kb: { ...kb, collectionItemId: "item-p1", fileName: "p.md" } },
      linkedFrom: [],
      linkedFromTotal: 0,
      sourceLinks: { s_0123456789ab: kb },
    });
    const page = await spacesBrainReadPage.handler({ docId: "p_1" }, ctx);
    expect(text(page)).toContain("# P (page, unreviewed) [clf-__TOOL_CALL_ID__#1]");
    expect(text(page)).toContain("[^1]: s_0123456789ab · 2026-12-01 [clf-__TOOL_CALL_ID__#2]");
    expect((page._meta?.["citations"] as unknown[]).length).toBe(2);

    fetchMock.mockResolvedValueOnce({ page: { docId: "p", title: "P", body: "B" }, linkedFrom: [], linkedFromTotal: 0 });
    const plain = await spacesBrainReadPage.handler({ docId: "p" }, ctx);
    expect(plain._meta).toBeUndefined();
    expect(text(plain)).not.toContain("[clf-");
  });

  it("needs keywords or a meaning", async () => {
    const r = await spacesBrainSearch.handler({}, ctx);
    expect(r.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers a backend refusal with its message", async () => {
    refusal = Object.assign(new Error('Spaces API 404: {"error":"No such folder in your brain."}'), { status: 404 });
    const r = await spacesBrainSearch.handler({ keywords: "x", meaning: "y", folder: "nope" }, ctx);
    expect(text(r)).toBe("No such folder in your brain.");
  });

  it("reads a page and refuses a source id or a bad id", async () => {
    fetchMock.mockResolvedValue({ page: { docId: "p", title: "P", body: "B" }, linkedFrom: [], linkedFromTotal: 0 });
    expect(text(await spacesBrainReadPage.handler({ docId: "p", full: true }, ctx))).toContain("# P (page, unreviewed)");
    expect(fetchMock).toHaveBeenCalledWith("/api/vespaSearch/claw/brain/page/read", { method: "POST", body: JSON.stringify({ name: "p", full: true }) }, undefined, { sessionFallback: false });
    // By slug it is asked for sealed (`name`); as a docId only when the user's own Brain has no such page.
    fetchMock.mockReset();
    fetchMock.mockRejectedValueOnce(Object.assign(new Error("Spaces API 404: {}"), { status: 404 })).mockResolvedValue({ page: { docId: "p", title: "P", body: "B" }, linkedFrom: [], linkedFromTotal: 0 });
    expect(text(await spacesBrainReadPage.handler({ docId: "p" }, ctx))).toContain("# P (page, unreviewed)");
    expect(fetchMock.mock.calls.slice(0, 2).map((call) => call[1]?.body)).toEqual([JSON.stringify({ name: "p" }), JSON.stringify({ docId: "p" })]);
    expect(text(await spacesBrainReadPage.handler({ docId: "s_0123456789ab" }, ctx))).toContain("is a source id");
    expect((await spacesBrainReadPage.handler({ docId: "a b" }, ctx)).isError).toBe(true);
  });

  it("reads a page with everything it refers to, by title, and falls back to ids when titles fail", async () => {
    const page = {
      docId: "2026-03-10-fix",
      title: "Fix shipped",
      pageType: "event",
      body: "Body.",
      aliases: ["the fix"],
      identifiers: ["XYNE-11054"],
      links: { "1": "pulse" },
      partOf: "pulse-project",
      affects: ["pulse"],
      causedBy: "2026-03-01-bug",
      supersedes: [],
      participants: ["aman"],
      channelId: "ch_1",
    };
    fetchMock.mockResolvedValueOnce({ page, linkedFrom: [], linkedFromTotal: 0 });
    fetchMock.mockResolvedValueOnce({
      success: true,
      pages: [
        { docId: "pulse", title: "Pulse" },
        { docId: "pulse-project", title: "Pulse project" },
        { docId: "2026-03-01-bug", title: "Bug found" },
        { docId: "aman", title: "Aman" },
      ],
    });
    const out = text(await spacesBrainReadPage.handler({ docId: "2026-03-10-fix" }, ctx));
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/vespaSearch/claw/brain/titles",
      { method: "POST", body: JSON.stringify({ docIds: ["pulse", "pulse-project", "2026-03-01-bug", "aman"] }) },
      undefined,
      { sessionFallback: false },
    );
    expect(out).toContain("From the channel wiki (channel ch_1).");
    expect(out).toContain("Also called: the fix");
    expect(out).toContain("Identifiers: XYNE-11054");
    expect(out).toContain("Links: [1] Pulse (pulse)");
    expect(out).toContain("Part of: Pulse project (pulse-project)");
    expect(out).toContain("Affects: Pulse (pulse)");
    expect(out).toContain("Caused by: Bug found (2026-03-01-bug)");
    expect(out).toContain("Participants: Aman (aman)");
    expect(out).not.toContain("Supersedes:");

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce({ page, linkedFrom: [], linkedFromTotal: 0 });
    calls = 0;
    refusalOnSecondCall = new Error("Spaces API 502: {}");
    const plain = text(await spacesBrainReadPage.handler({ docId: "2026-03-10-fix" }, ctx));
    expect(plain).toContain("Affects: pulse");
    expect(plain).toContain("Caused by: 2026-03-01-bug");
  });

  it("reads a source as numbered lines and says where the rest is", async () => {
    fetchMock.mockResolvedValue({
      source: { sourceId: "s_0123456789ab", title: "Call", origin: "call", ingestedAt: Date.UTC(2026, 2, 1) },
      chunks: [{ text: "Call > A\n\nhello\nworld", span: "L1-2" }],
      from: 1,
      to: 2,
      total: 10,
    });
    const out = text(await spacesBrainReadSource.handler({ sourceId: "S_0123456789AB", to: 2 }, ctx));
    expect(fetchMock).toHaveBeenCalledWith("/api/vespaSearch/claw/brain/source?sourceId=s_0123456789ab&to=2", undefined, undefined, { sessionFallback: false });
    expect(out).toBe(["# Call", "call · 2026-03-01", "Lines 1-2 of 10:", "", "L1: hello", "L2: world", "", "(more: call spaces-brain-read-source with from=3)"].join("\n"));
  });

  it("lists folders by path", async () => {
    fetchMock.mockResolvedValue({ folders: [{ folderId: "fd_2", path: "b" }, { folderId: "fd_1", path: "a" }] });
    expect(text(await spacesBrainFolders.handler({}, ctx))).toBe("- fd_1  a\n- fd_2  b");
  });

  it("passes a scope on to every route, and leaves an unknown one out", async () => {
    fetchMock.mockResolvedValue({ totalCount: 0, pages: [], sources: [], opened: [] });
    await spacesBrainSearch.handler({ keywords: "x", meaning: "y", scope: "channels" }, ctx);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toContain('"scope":"channels"');
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ totalCount: 0, pages: [], sources: [], opened: [] });
    await spacesBrainSearch.handler({ keywords: "x", meaning: "y", scope: "everything" }, ctx);
    expect(fetchMock.mock.calls[0]?.[1]?.body).not.toContain("scope");
    fetchMock.mockResolvedValue({ page: { docId: "p", title: "P", body: "B" }, linkedFrom: [], linkedFromTotal: 0 });
    await spacesBrainReadPage.handler({ docId: "p", scope: "calls" }, ctx);
    expect(fetchMock).toHaveBeenLastCalledWith("/api/vespaSearch/claw/brain/page/read", { method: "POST", body: JSON.stringify({ name: "p", scope: "calls" }) }, undefined, { sessionFallback: false });
    fetchMock.mockResolvedValue({ source: { sourceId: "s_0123456789ab" }, chunks: [], from: 1, to: 1, total: 1 });
    await spacesBrainReadSource.handler({ sourceId: "s_0123456789ab", scope: "all" }, ctx);
    expect(fetchMock).toHaveBeenLastCalledWith("/api/vespaSearch/claw/brain/source?sourceId=s_0123456789ab&scope=all", undefined, undefined, { sessionFallback: false });
    fetchMock.mockResolvedValue({ folders: [] });
    await spacesBrainFolders.handler({ scope: "channels" }, ctx);
    expect(fetchMock).toHaveBeenLastCalledWith("/api/vespaSearch/claw/brain/folders?scope=channels", undefined, undefined, { sessionFallback: false });
  });
});

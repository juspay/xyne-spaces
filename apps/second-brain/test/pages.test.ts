import { describe, expect, test } from "vitest";
import { generatedFor, withGenerated } from "../src/derive.js";
import { embedText, parsePage, type Page } from "../src/pages.js";
import { chunkSource, htmlToText, toText } from "../src/sources.js";
import { pickChunks } from "../src/vespa.js";

const SRC = "s_dc3efe98ae62";
const page = (body: string, fm: Record<string, string> = {}) =>
  [
    "---",
    `docId: ${fm.docId ?? "self-attention"}`,
    `title: ${fm.title ?? "Self-attention"}`,
    `type: ${fm.type ?? "thing"}`,
    `kind: ${fm.kind ?? "concept"}`,
    "aliases: [attention]",
    `oneLiner: ${fm.oneLiner ?? "Mechanism that lets every token in a sequence weigh every other token."}`,
    "status: draft",
    ...(fm.extra ? fm.extra.split("\n") : []),
    "updatedAt: 2026-12-07",
    "---",
    body,
  ].join("\n");

const cited = (text: string) => `${text}[^1]\n\n[^1]: ${SRC} L10-24 · 2026-12-07`;

describe("parsePage", () => {
  test("accepts a well-formed thing page with links and footnotes", () => {
    const { page: p, errors } = parsePage(
      "wiki/thing/self-attention.md",
      page(`# Self-attention\n\nCore of the [encoder-decoder model][1] and cited[^1].\n\n[1]: [[transformer|Transformer]]\n\n[^1]: ${SRC} L10-24 · 2026-12-07`),
    );
    expect(errors).toEqual([]);
    expect(p!.links).toEqual({ "1": "transformer" });
    expect(p!.footnotes["1"]).toEqual({ sourceId: SRC, span: "L10-24", date: "2026-12-07" });
    expect(p!.sources).toEqual([{ sourceId: SRC, span: "L10-24" }]);
  });

  test("flags undefined, unused and vague links, and stray wikilinks", () => {
    const { errors } = parsePage(
      "wiki/thing/self-attention.md",
      page(`See [here][1] and [the model][2] and [[transformer]][^1].\n\n[1]: [[a|A]]\n[3]: [[c|C]]\n\n[^1]: ${SRC} L1 · 2026-12-07`),
    );
    const all = errors.join("\n");
    expect(all).toMatch(/anchor text "here"/);
    expect(all).toMatch(/\[2\] is used but has no definition/);
    expect(all).toMatch(/\[3\] is defined but never used/);
    expect(all).toMatch(/wikilinks\]\] are only allowed/);
  });

  test("requires footnotes, well-formed footnote lines, and matching uses", () => {
    expect(parsePage("wiki/thing/self-attention.md", page("No citations here.")).errors.join("\n")).toMatch(/at least one footnote/);
    const bad = parsePage("wiki/thing/self-attention.md", page(`Fact[^1] and[^2].\n\n[^1]: ${SRC} 10-24\n[^3]: ${SRC} L1 · 2026-12-07`)).errors.join("\n");
    expect(bad).toMatch(/must look like/);
    expect(bad).toMatch(/\[\^2\] is used but not defined/);
    expect(bad).toMatch(/\[\^3\] is defined but never used/);
  });

  test("enforces file name, folder, generic titles, oneLiner length and word limit", () => {
    const long = Array.from({ length: 1300 }, () => "word").join(" ");
    const { errors } = parsePage("wiki/event/other.md", page(cited(long), { title: "Meeting notes", oneLiner: "Too short." }));
    const all = errors.join("\n");
    expect(all).toMatch(/must equal the file name "other"/);
    expect(all).toMatch(/folder "event" but type is "thing"/);
    expect(all).toMatch(/title "Meeting notes" is generic/);
    expect(all).toMatch(/oneLiner has 2 words/);
    expect(all).toMatch(/body has 13\d\d words; the limit is 1200/);
  });

  test("events need a date prefix, affects, and a state for status events", () => {
    const ev = (docId: string, extra: string) =>
      parsePage(`wiki/event/${docId}.md`, page(cited("The track was blocked by the connector."), { docId, type: "event", kind: "status", title: "Spaces connector blocked", extra }));
    expect(ev("2026-12-08-blocked", "date: 2026-12-08\naffects: [spaces-connector]\nstate: blocked").errors).toEqual([]);
    const bad = ev("blocked", "date: 2026-12-08\nstate: stuck").errors.join("\n");
    expect(bad).toMatch(/must start with its date/);
    expect(bad).toMatch(/must list the things it affects/);
    expect(bad).toMatch(/state: one of/);
  });

  test("generated sections are ignored by validation and embedding", () => {
    const body = `# Vespa\n\nSearch engine[^1].\n\n<!-- generated: do not edit -->\n## Timeline\n\n- 2026-12-07 · [[x|X]] — y\n<!-- /generated -->\n\n[^1]: ${SRC} L1 · 2026-12-07`;
    const { page: p, errors } = parsePage("wiki/thing/self-attention.md", page(body));
    expect(errors).toEqual([]);
    const t = embedText(p!);
    expect(t).not.toContain("Timeline");
    expect(t).not.toContain("[^1]");
    expect(t).not.toContain(SRC);
  });
});

describe("sources", () => {
  test("chunks on headings with line spans and a context prefix", () => {
    const text = "# Doc\n\nIntro line.\n\n## Part A\n\nAlpha.\n\n## Part B\n\nBeta.\n";
    const chunks = chunkSource(text, "Doc");
    expect(chunks.map((c) => c.span)).toEqual(["L1-4", "L5-8", "L9-12"]);
    expect(chunks[1]!.text.startsWith("Doc > Part A\n\n")).toBe(true);
    expect(chunks[0]!.text.startsWith("Doc\n\n")).toBe(true);
  });

  test("converts HTML to text and rejects binaries", () => {
    expect(htmlToText("<html><head><title>x</title></head><body><h2>Hi &amp; bye</h2><p>One</p><script>bad()</script></body></html>")).toBe("## Hi & bye\n\nOne\n");
    expect(toText("a.png", Buffer.from("x"))).toBeNull();
    expect(toText("a.txt", Buffer.from([0x61, 0x00, 0x62]))).toBeNull();
  });
});

describe("pickChunks", () => {
  test("prefers the semantically closest chunk, then lexical, then fills in order", () => {
    const features = {
      chunk_vector: { type: "tensor(p{})", cells: [{ address: { p: "3" }, value: 1 }] },
      chunk_lexical: { type: "tensor(p{})", cells: [{ address: { p: "1" }, value: 2.5 }, { address: { p: "0" }, value: 0.4 }] },
    };
    expect(pickChunks(features, 5, 2)).toEqual([3, 1]);
    expect(pickChunks({}, 3, 2)).toEqual([0, 1]);
  });
});

describe("folders", async () => {
  const { folderSegments, withAncestors } = await import("../src/folders.js");
  test("splits an upload path into folder segments", () => {
    expect(folderSegments("notes/ml/papers/attention.md")).toEqual(["notes", "ml", "papers"]);
    expect(folderSegments("attention.md")).toEqual([]);
    expect(folderSegments("./notes//x.md")).toEqual(["notes"]);
    expect(folderSegments("../../etc/x.md")).toEqual(["etc"]);
  });
  test("a folder scope includes its ancestors", () => {
    expect(
      withAncestors({ docId: "fd_c", name: "c", path: "a/b/c", parentId: "fd_b", ancestorIds: ["fd_a", "fd_b"], createdAt: "" }),
    ).toEqual(["fd_a", "fd_b", "fd_c"]);
  });
});

describe("derive", () => {
  const mk = (over: Partial<Page>): Page =>
    ({ docId: "", title: "", type: "thing", kind: "", aliases: [], oneLiner: "", identifiers: [], status: "draft", updatedAt: "",
       partOf: "", owner: "", url: "", date: "", affects: [], participants: [], causedBy: [], supersedes: [], state: "",
       body: "", prose: "", links: {}, footnotes: {}, sources: [], path: "", contentHash: "", ...over }) as Page;
  const pages = new Map(
    [
      mk({ docId: "brain", title: "Second brain", kind: "project" }),
      mk({ docId: "connector", title: "Spaces connector", kind: "track", partOf: "brain", owner: "nasim" }),
      mk({ docId: "nasim", title: "Nasim", kind: "person" }),
      mk({ docId: "2026-12-01-started", title: "Connector started", type: "event", kind: "status", state: "in-progress", date: "2026-12-01", affects: ["connector"] }),
      mk({ docId: "2026-12-08-blocked", title: "Connector blocked", type: "event", kind: "status", state: "blocked", date: "2026-12-08", affects: ["connector"], causedBy: ["2026-12-01-started"] }),
    ].map((p) => [p.docId, p]),
  );
  test("project gets a Tracks table with the latest state and a Logbook, newest first", () => {
    const g = generatedFor(pages.get("brain")!, pages, "2026-12-09");
    expect(g).toContain("| [[connector|Spaces connector]] | blocked | 2026-12-08 | [[nasim|Nasim]] |");
    expect(g.indexOf("2026-12-08")).toBeLessThan(g.indexOf("2026-12-01 ·"));
  });
  test("tracks go stale after 14 days without an update", () => {
    expect(generatedFor(pages.get("brain")!, pages, "2027-01-01")).toContain("blocked (stale)");
  });
  test("events list what they led to", () => {
    expect(generatedFor(pages.get("2026-12-01-started")!, pages)).toContain("## Led to");
  });
  test("the block goes before the definitions and replaces an old one", () => {
    const body = "Prose[^1].\n\n<!-- generated: do not edit -->\nold\n<!-- /generated -->\n\n[^1]: s_dc3efe98ae62 L1 · 2026-12-07";
    const out = withGenerated(body, "<!-- generated: do not edit -->\nnew\n<!-- /generated -->");
    expect(out).not.toContain("old");
    expect(out.indexOf("new")).toBeLessThan(out.indexOf("[^1]:"));
  });
});

describe("people", async () => {
  const { personDocId } = await import("../src/people.js");
  test("person docIds come from the name and avoid collisions", () => {
    expect(personDocId("Rajaprabhu Natrajan", "cmabc123456", new Set())).toBe("rajaprabhu-natrajan");
    expect(personDocId("Rajaprabhu Natrajan", "cmabc123456", new Set(["rajaprabhu-natrajan"]))).toBe("rajaprabhu-natrajan-123456");
  });
  test("events may list participants as plain names", () => {
    const { errors } = parsePage(
      "wiki/event/2026-12-07-release-retriggered.md",
      page("Rajaprabhu re-triggered the build[^1].\n\n[^1]: s_dc3efe98ae62 L5-7 · 2026-12-07", {
        docId: "2026-12-07-release-retriggered", type: "event", kind: "incident", title: "Push dashboard failed; build 1547 re-triggered",
        extra: "date: 2026-12-07\naffects: [xyne-spaces]\nparticipants: [Rajaprabhu Natrajan]",
      }),
    );
    expect(errors).toEqual([]);
  });
});

describe("usage-limit pause", async () => {
  const { resumeTime } = await import("../src/jobs.js");
  test("reads the retry time from the provider's message", () => {
    const now = new Date(2026, 11, 7, 15, 50);
    const at = resumeTime("You've hit your usage limit … or try again at 6:51 PM.", now)!;
    expect([at.getHours(), at.getMinutes(), at.getDate()]).toEqual([18, 52, 7]);
    expect(resumeTime("try again at 9:05 AM", now)!.getDate()).toBe(8);
    expect(resumeTime("some other error", now)).toBeNull();
    expect(resumeTime("You've hit your limit · resets 7pm (Asia/Kolkata)", now)!.getHours()).toBe(19);
  });
});

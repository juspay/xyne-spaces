import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
const findBySlug = vi.hoisted(() => vi.fn());
vi.mock("../repositories/index.js", () => ({ agentRepository: { findBySlug } }));
vi.mock("../routes/tools.js", () => ({ buildAvailableToolsCatalog: vi.fn() }));

const { buildAgentUpdateCardFlow, describeAgentUpdate } = await import("./agent-update-card.js");

const row = {
  name: "Release Notes",
  slug: "release-notes",
  description: "Writes release notes",
  // The column holds the stored prompt's marker.
  systemPrompt: `⟦text:t_${"a".repeat(24)}⟧`,
  modelId: "claude-sonnet-5",
  color: null,
};

describe("describeAgentUpdate", () => {
  it("lists only the scalar fields that actually change", () => {
    const { changes, note } = describeAgentUpdate(row, {
      slug: "release-notes",
      name: "Release Notes",
      description: "Writes concise release notes",
      color: "#6366f1",
    });

    expect(changes).toEqual([
      { field: "description", label: "Description", before: "Writes release notes", after: "Writes concise release notes" },
      { field: "color", label: "Colour", after: "#6366f1" },
    ]);
    expect(note).toBeUndefined();
  });

  it("shows a replacement prompt whole, without the current one", () => {
    const systemPrompt = `You write changelogs.\n${"One line.\n".repeat(500)}Last\u200b line.`;
    const { changes, note } = describeAgentUpdate(row, { slug: "release-notes", systemPrompt });
    expect(changes).toEqual([
      { field: "systemPrompt", label: "New system prompt (replaces the current one)", after: systemPrompt.replace("\u200b", "\\u{200b}") },
    ]);
    expect(note).toBeUndefined();
  });

  it("says when a replacement prompt is too long to approve on the card", () => {
    const { changes, note } = describeAgentUpdate(row, { slug: "release-notes", systemPrompt: "x".repeat(20_001) });
    expect(changes[0]).toMatchObject({ field: "systemPrompt", after: "too long to show here" });
    expect(note).toContain("Claw on the web");
  });

  it("gives prompt edits by count", () => {
    const { changes, note } = describeAgentUpdate(row, { slug: "release-notes", promptEdits: [{ oldText: "Keep them short.", newText: "x" }] });
    expect(changes).toEqual([{ field: "systemPrompt", label: "System prompt", after: "changed (1 edit)" }]);
    expect(note).toContain("approved in Claw");
  });

  it("shows tools added and removed by label and notes unknown ones", () => {
    const { changes, note } = describeAgentUpdate(
      row,
      { slug: "release-notes", tools: ["github", "web-search", "nope"] },
      {
        before: [
          { id: "spaces", label: "Spaces" },
          { id: "github", label: "GitHub" },
        ],
        after: [
          { id: "github", label: "GitHub" },
          { id: "web-search", label: "Web Search" },
        ],
        unknown: ["nope"],
      },
    );

    expect(changes).toEqual([{ field: "tools", label: "Tools", added: ["Web Search"], removed: ["Spaces"] }]);
    expect(note).toContain("nope");
  });

  it("omits a tools change that resolves to the same set", () => {
    const same = [{ id: "github", label: "GitHub" }];
    const { changes } = describeAgentUpdate(row, { slug: "release-notes", tools: ["github"] }, { before: same, after: same, unknown: [] });

    expect(changes).toEqual([]);
  });

  it("returns no changes when nothing differs", () => {
    expect(describeAgentUpdate(row, { slug: "release-notes", name: "Release Notes" }).changes).toEqual([]);
  });
});

describe("buildAgentUpdateCardFlow", () => {
  it("shows the prompt and description exactly as the signed action carries them", async () => {
    findBySlug.mockResolvedValue({ ...row, scope: "global", config: {} });
    const systemPrompt = `You write changelogs.\n${"Group by package.\n".repeat(500)}End with the migration steps.`;
    const description = `Writes changelogs. ${"Covers every package. ".repeat(40)}Ends with migrations.`;
    const flow = await buildAgentUpdateCardFlow(
      { serverType: "agent-tools", tool: "update-agent", params: { slug: "release-notes", systemPrompt, description }, userId: "u1", signature: "sig", agentSlug: "architect", cardId: "card-1", pendingSignature: "p" },
      "org-1",
    );

    const signed = JSON.parse((flow!.data as { params: string }).params) as Record<string, string>;
    const { changes } = flow!.components[0]!.props as { changes: Array<{ field: string; after?: string }> };
    const shown = Object.fromEntries(changes.map((c) => [c.field, c.after]));
    expect(shown).toEqual({ systemPrompt: signed["systemPrompt"], description: signed["description"] });
  });

  it.each(["Release-Notes", " release notes ", "release_notes"])("is about the agent the approval changes, however its slug is written: %s", async (slug) => {
    findBySlug.mockImplementation(async (s: string) => (s === row.slug ? { ...row, scope: "global", config: {} } : null));
    const flow = await buildAgentUpdateCardFlow(
      { serverType: "agent-tools", tool: "update-agent", params: { slug, systemPrompt: "You write changelogs." }, userId: "u1", signature: "sig", agentSlug: "architect", cardId: "card-1", pendingSignature: "p" },
      "org-1",
    );
    expect(flow!.components[0]!.props).toMatchObject({ agent: { slug: row.slug }, changes: [{ field: "systemPrompt", after: "You write changelogs." }] });
  });
});

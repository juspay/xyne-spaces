import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadCustomTools } from "../src/custom-tools.js";
import { readsSandboxOnly, sandboxToolsFor, withoutSelfStarting } from "../src/read-only-sandbox.js";
import { classifyToolRisk, getAllCustomTools, openPaletteAdmits, SBX_GIT } from "xyne-claw-shared";

/**
 * The open palette exists to "let an agent reach tools nobody granted it".
 *
 * `loadCustomTools` used to drop whole agent-gated sources (custom:sandbox,
 * custom:research-agent, custom:generate-image) one layer ABOVE the palette, so
 * the palette had nothing left to admit: an agent with `openPalette: "all"` saw
 * exactly what `"off"` saw, and `load-tools sandbox-read-file` answered
 * "Unknown" for a source the deployment ships. Prod symptom: the catalog
 * advertised 207 tools across 31 sources, custom:sandbox absent, and the model
 * concluded the tools were granted only to other agents.
 */
const names = (tools: { name: string }[]) => new Set(tools.map((t) => t.name));

function load(openPalette: "off" | "read" | "all", custom: string[] = []) {
  return loadCustomTools(
    { tools: { openPalette, custom } } as Record<string, unknown>,
    { agentSlug: "probe-agent", userId: "u1" },
  ).tools;
}

describe("open palette reaches agent-gated custom sources", () => {
  it("does NOT surface sandbox tools when the palette is off", () => {
    const n = names(load("off"));
    expect(n.has("sandbox-read-file")).toBe(false);
    expect(n.has("sandbox-create")).toBe(false);
  });

  it("surfaces sandbox tools when the palette is on but no sandbox slug is selected", () => {
    const n = names(load("all"));
    expect(n.has("sandbox-read-file")).toBe(true);
    expect(n.has("sandbox-create")).toBe(true);
    expect(n.has("sandbox-run")).toBe(true);
  });

  it("keeps the selection path working unchanged", () => {
    const n = names(load("off", ["sandbox-create"]));
    expect(n.has("sandbox-read-file")).toBe(true);
  });

  it("never surfaces hard-excluded sources, palette or not", () => {
    // These are correctness rules (claw-auth executes them; loading them
    // in-process would duplicate tool names), not grants.
    for (const mode of ["off", "all"] as const) {
      const sources = new Set(
        load(mode).map((t) => (t as { source?: string }).source ?? ""),
      );
      expect(sources.has("custom:google")).toBe(false);
      expect(sources.has("custom:microsoft")).toBe(false);
      expect(sources.has("custom:orchestrator")).toBe(false);
      expect(sources.has("custom:webfetch")).toBe(false);
    }
  });
});

/**
 * `isWriteTool` is tri-state: `false` is a CLAIM of read-only that
 * classifyToolRisk trusts, `undefined` means nothing knows. Flattening
 * undefined to false made every undeclared custom tool look like a read tool,
 * which would have let `openPalette: "read"` admit sandbox-write-file.
 */
describe("undeclared custom tools do not claim to be read-only", () => {
  it("classifies write-shaped sandbox tools as writes", () => {
    const tools = load("all");
    const byName = new Map(tools.map((t) => [t.name, t as { isWriteTool?: boolean }]));
    for (const name of ["sandbox-write-file", "sandbox-edit-file", "sandbox-create"]) {
      const tool = byName.get(name);
      expect(tool, name).toBeDefined();
      expect(tool!.isWriteTool, name).toBeUndefined();
      expect(classifyToolRisk(name, tool!.isWriteTool), name).toBe("write");
    }
  });

  it("still classifies sandbox-destroy as destructive", () => {
    const tool = load("all").find((t) => t.name === "sandbox-destroy") as { isWriteTool?: boolean };
    expect(classifyToolRisk("sandbox-destroy", tool.isWriteTool)).toBe("destructive");
  });

  it("keeps a tool's own word that it only reads", () => {
    const registered = getAllCustomTools().find((t) => t.slug === "sandbox-write-file")!;
    registered.isWriteTool = false;
    try {
      const tool = load("all").find((t) => t.name === "sandbox-write-file") as { isWriteTool?: boolean };
      expect(tool.isWriteTool).toBe(false);
    } finally {
      delete registered.isWriteTool;
    }
  });

  it("classifies the collection runner as a write", () => {
    const tool = load("all").find((t) => t.name === "postman-sbx-run-collection") as { isWriteTool?: boolean };
    expect(tool.isWriteTool).toBeUndefined();
    expect(openPaletteAdmits("read", "postman-sbx-run-collection", tool.isWriteTool)).toBe(false);
  });
});

describe("read-only runs", () => {
  it("leave out every tool that writes to a sandbox or runs code in it", () => {
    const loaded = names(load("all"));
    for (const name of [
      "sandbox-run", "sandbox-run-detached", "sandbox-write-file", "sandbox-edit-file", "sandbox-copy-in",
      "sandbox-create", "sandbox-destroy", "postman-sbx-run-collection", "create-video-explainer",
    ]) {
      expect(loaded.has(name), name).toBe(true);
      expect(SBX_GIT.disabledTools, name).toContain(name);
    }
  });

  const run = { restricted: false, forced: false, readOnlyJob: false };
  it.each([
    ["a plan, a brief or a proactive run", { ...run, restricted: true }, true],
    ["an agent set to only read", { ...run, forced: true }, true],
    ["a scheduled run", { ...run, readOnlyJob: true }, true],
    ["a scheduled run pinned to a repository", { ...run, readOnlyJob: true, pinnedProfile: { repoUrl: "https://example.com/r" } }, true],
    ["a scheduled run pinned to a profile without one", { ...run, readOnlyJob: true, pinnedProfile: {} }, false],
    ["an ordinary run", run, false],
  ])("%s", (_what, of, readOnly) => {
    expect(readsSandboxOnly(of)).toBe(readOnly);
    const left = names(sandboxToolsFor(readsSandboxOnly(of), load("all")));
    for (const name of ["sandbox-write-file", "sandbox-run", "sandbox-run-detached"]) expect(left.has(name), name).toBe(!readOnly);
    expect(left.has("sandbox-read-file")).toBe(true);
  });

  it.each([
    ["a scheduled run", { scheduled: true, artifactApp: false }, ["schedule-task"]],
    // Disabled (Artifact apps): create-app, publish-app and read-app-file are not registered.
    ["an artifact app's run", { scheduled: false, artifactApp: true }, ["schedule-task"]],
    ["any other run", { scheduled: false, artifactApp: false }, []],
  ])("%s starts nothing of its own kind", (_what, startedBy, gone) => {
    const all = load("all");
    const left = names(withoutSelfStarting(startedBy, all));
    expect([...names(all)].filter((name) => !left.has(name)).sort()).toEqual(gone);
  });

  // The palette is put together inside /run's handler, so check there that all of it starts from the one list.
  it("take the list before the catalog, the subagents and a delegated agent get their tools", () => {
    const src = readFileSync(new URL("../src/routes/run.ts", import.meta.url), "utf8");
    expect(src).toContain("const restrictedMode = isPlanMode || isDailyBrief || isProactivity;");
    expect(src).toContain("const customToolDefs = withoutSelfStarting(startedBy, sandboxToolsFor(readOnlySandbox, customToolsResult.tools));");
    expect(src).toContain('withoutSelfStarting(startedBy, sandboxToolsFor(calleeMeta["forceReadOnlySandbox"] === "true", calleeCustom.tools))');
    expect(src).not.toContain('"sandbox-run-detached"');
  });
});

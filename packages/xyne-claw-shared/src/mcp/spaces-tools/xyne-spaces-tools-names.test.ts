/** Compares xyne-claw-shared/mcp/spaces-tool-names with the tools of xyne-spaces-tools.ts. */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { SDLC_TOOL_NAMES } from "../../sdlc/registry.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SPACES_BRAIN_TOOL_NAMES, SPACES_DIRECT_VESPA_TOOL_NAMES, spacesMcpToolNames } from "../spaces-tool-names.js";
import { xyneSpacesAdapter } from "../connectors/adapters/xyne-spaces.js";
import { xyneSpacesAppToolsAdapter } from "../connectors/adapters/xyne-spaces-app-tools.js";

describe("spaces tool name list", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("matches the tools, the Vespa tools included", async () => {
    const { tools } = await import("./xyne-spaces-tools.js");
    expect(spacesMcpToolNames()).toEqual(tools.map((t) => t.name));
    expect(spacesMcpToolNames()).toEqual(expect.arrayContaining([...SPACES_DIRECT_VESPA_TOOL_NAMES]));
  });

  it("lists the brain tools only with BRAIN_SEARCH on", async () => {
    vi.stubEnv("BRAIN_SEARCH", "true");
    vi.resetModules();
    const { tools } = await import("./xyne-spaces-tools.js");
    expect(tools.map((t) => t.name)).toEqual(spacesMcpToolNames(true));
    expect(spacesMcpToolNames(true)).toEqual(expect.arrayContaining([...SPACES_BRAIN_TOOL_NAMES]));
    expect(spacesMcpToolNames(false)).not.toEqual(expect.arrayContaining([SPACES_BRAIN_TOOL_NAMES[0]]));
  });

  it("requires approval for non-GET requests except named queries and dry-run validation", () => {
    const readPosts = new Set([
      "spaces-vespa-search", "spaces-corpus-scan", "spaces-evidence-pack", "spaces-desk-metrics",
      "spaces-brain-search", "spaces-brain-read-page", "spaces-automation-validate",
      "spaces-sdlc-list-artifacts", "spaces-sdlc-read-artifact", "spaces-sdlc-list-repositories",
      "spaces-sdlc-list-tracks", "spaces-sdlc-list-artifact-types", "spaces-sdlc-list-entity-links",
      "spaces-sdlc-list-artifact-versions",
    ]);
    const postHelpers = new Set(["sdlcClawCall", "sdlcFetch", "writeCanvas", "clawVespa", "titlesFor"]);
    const writes = new Set<string>();
    for (const file of ["xyne-spaces-tools.ts", "brain-tools.ts"]) {
      const source = ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node, tool?: string): void {
        if (ts.isObjectLiteralExpression(node)) {
          const fields = node.properties.filter(ts.isPropertyAssignment);
          const name = fields.find((p) => p.name.getText() === "name")?.initializer;
          if (name && fields.some((p) => p.name.getText() === "inputSchema")) {
            tool = ts.isStringLiteral(name) ? name.text : SDLC_TOOL_NAMES[name.getText().split(".")[1] as keyof typeof SDLC_TOOL_NAMES];
            expect(tool, name.getText()).toBeTruthy();
          }
        }
        let method: string | undefined;
        if (ts.isPropertyAssignment(node) && node.name.getText() === "method" && ts.isStringLiteralLike(node.initializer)) {
          method = node.initializer.text.toUpperCase();
        }
        if (ts.isCallExpression(node)) {
          const helper = node.expression.getText();
          if (postHelpers.has(helper) || (helper === "brainFetch" && node.arguments.length > 1)) method = "POST";
        }
        if (tool && method && method !== "GET" && !(method === "POST" && readPosts.has(tool))) writes.add(tool);
        ts.forEachChild(node, (child) => visit(child, tool));
      }
      visit(source);
    }
    expect([...writes]).toEqual(expect.arrayContaining(["spaces-automation-create", "spaces-automation-update"]));
    for (const name of writes) expect(xyneSpacesAdapter.readTools).not.toContain(name);
  });

  it("runs the Vespa tools without approval on both Spaces adapters", () => {
    for (const adapter of [xyneSpacesAdapter, xyneSpacesAppToolsAdapter]) expect(adapter.readTools).toEqual(expect.arrayContaining([...SPACES_DIRECT_VESPA_TOOL_NAMES]));
  });

  it("runs the brain tools without approval for a user", () => {
    expect(xyneSpacesAdapter.readTools).toEqual(expect.arrayContaining([...SPACES_BRAIN_TOOL_NAMES]));
  });
});

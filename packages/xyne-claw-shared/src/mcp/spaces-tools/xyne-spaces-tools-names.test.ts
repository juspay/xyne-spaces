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

  it("sends only the listed queries besides GETs from tools that run without approval", () => {
    // The data plane allows the same routes per read tool: add a new one there too
    // (xyne-spaces-private apps/claw-encryption/src/plane/spaces_transit.rs read_request).
    const queries: Record<string, string[]> = {
      "spaces-vespa-search": ["vespaSearch/areas/search"],
      "spaces-corpus-scan": ["vespaSearch/areas/corpus-scan"],
      "spaces-evidence-pack": ["vespaSearch/areas/evidence-pack"],
      "spaces-brain-search": ["vespaSearch/brain/search", "vespaSearch/brain/titles"],
      "spaces-brain-read-page": ["vespaSearch/brain/file/read", "vespaSearch/brain/page/read", "vespaSearch/brain/titles"],
      "spaces-desk-metrics": ["desk-metrics/query"],
      "spaces-sdlc-list-repositories": ["sdlc/repositories/list"],
      "spaces-sdlc-list-tracks": ["sdlc/tracks/list"],
      "spaces-sdlc-list-artifact-types": ["sdlc/artifact-types/list"],
      "spaces-sdlc-list-entity-links": ["sdlc/entity-links/list"],
      "spaces-sdlc-list-artifacts": ["sdlc/artifacts/list", "sdlc/wiki-pages/list"],
      "spaces-sdlc-read-artifact": ["sdlc/artifacts/read"],
      "spaces-sdlc-list-artifact-versions": ["sdlc/artifacts/versions/list"],
      // The data plane runs these two only in a Brain build, not as reads, so its route list leaves them out.
      "spaces-brain-check-pages": ["vespaSearch/brain/file/read", "vespaSearch/brain/pages/check", "vespaSearch/brain/pages/versions"],
      "spaces-brain-find-task": ["vespaSearch/brain/tasks/search"],
      // No Claw user route: the data plane has no door for it.
      "spaces-automation-validate": ["/api/automations/validate"],
    };
    // The helpers that POST when given a body: which argument is the path, and what it is under.
    const helpers: Record<string, [number, string]> = {
      brainFetch: [0, "/api/vespaSearch/claw/brain"], clawVespa: [0, ""], sdlcFetch: [0, "/api/sdlc/claw"], sdlcClawCall: [1, "/api/sdlc/claw"],
    };
    const routes = new Map<string, Set<string>>();
    const calls = new Map<string, Set<string>>();
    const add = (map: Map<string, Set<string>>, key: string, value: string) => map.set(key, (map.get(key) ?? new Set()).add(value));

    for (const file of ["xyne-spaces-tools.ts", "brain-tools.ts", "brain-build-tools.ts", "brain-people-task-tools.ts"]) {
      const source = ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node, owner: string): void => {
        if (ts.isObjectLiteralExpression(node)) {
          const fields = node.properties.filter(ts.isPropertyAssignment);
          const name = fields.find((p) => p.name.getText() === "name")?.initializer;
          if (name && fields.some((p) => p.name.getText() === "inputSchema")) {
            const tool = ts.isStringLiteral(name) ? name.text : SDLC_TOOL_NAMES[name.getText().split(".")[1] as keyof typeof SDLC_TOOL_NAMES];
            expect(tool, name.getText()).toBeTruthy();
            owner = tool;
          }
        }
        if (ts.isCallExpression(node)) {
          const called = node.expression.getText();
          const [at, under] = helpers[called] ?? [0, ""];
          const path = node.arguments[at];
          const posts = helpers[called] ? node.arguments.length > at + 1 : node.arguments.some((arg) => /method: "(?!GET")/.test(arg.getText()));
          if (posts && path && /Fetch$|Request$|^clawVespa$|^sdlcClawCall$/.test(called)) {
            const route = under + (ts.isStringLiteralLike(path) ? path.text : path.getText());
            add(routes, owner, route.replace(/^\/api\/([^/]+)\/claw\//, "$1/"));
          }
          if (!helpers[called]) add(calls, owner, called);
        }
        ts.forEachChild(node, (child) => visit(child, owner));
      };
      for (const statement of source.statements) {
        visit(statement, ts.isFunctionDeclaration(statement) ? statement.name!.text : ts.isVariableStatement(statement) ? statement.declarationList.declarations[0]!.name.getText() : "");
      }
    }
    /** What `name` and the functions it calls send, other than GETs. */
    const sent = (name: string, seen = new Set<string>()): string[] => {
      if (seen.has(name)) return [];
      seen.add(name);
      return [...(routes.get(name) ?? []), ...[...(calls.get(name) ?? [])].flatMap((called) => sent(called, seen))];
    };
    const reads = xyneSpacesAdapter.readTools!;
    expect(Object.fromEntries(reads.map((name) => [name, [...new Set(sent(name))].sort()]).filter(([, found]) => found!.length))).toEqual(queries);
    // The scan sees the writes, which ask.
    for (const name of ["spaces-automation-create", "spaces-automation-update", "spaces-brain-write-page", "spaces-create-ticket"]) {
      expect(sent(name), name).not.toEqual([]);
      expect(reads).not.toContain(name);
    }
  });

  it("runs the Vespa tools without approval on both Spaces adapters", () => {
    for (const adapter of [xyneSpacesAdapter, xyneSpacesAppToolsAdapter]) expect(adapter.readTools).toEqual(expect.arrayContaining([...SPACES_DIRECT_VESPA_TOOL_NAMES]));
  });

  it("runs the brain tools without approval for a user", () => {
    expect(xyneSpacesAdapter.readTools).toEqual(expect.arrayContaining([...SPACES_BRAIN_TOOL_NAMES]));
  });
});

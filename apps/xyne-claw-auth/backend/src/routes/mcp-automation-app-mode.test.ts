import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tools as spacesTools } from "../mcp/servers/xyne-spaces-tools.js";

const here = dirname(fileURLToPath(import.meta.url));
const mcpSrc = readFileSync(resolve(here, "./mcp.ts"), "utf8");
// The handlers moved to surfaces/spaces/mention-dispatch.ts in the
// XYNE-67486 pure-move split. These pins search text and slice between
// markers that pair up inside one function, so reading the two files
// concatenated keeps every assertion's meaning unchanged.
const webhookSrc =
  readFileSync(resolve(here, "./webhook.ts"), "utf8") +
  readFileSync(resolve(here, "../surfaces/spaces/mention-dispatch.ts"), "utf8");
const serverSrc = readFileSync(
  resolve(here, "../mcp/servers/xyne-spaces-app-tools-server.ts"),
  "utf8",
);

// The automation app-mode swap is decided at ENTRY BUILD (which servers get
// listed), not by splicing the finished listing. These tests pin the load-
// bearing pieces of that design so a refactor can't silently revert to the
// old post-hoc swap/de-dup or lose the explicit dispatch flag.

const helper = () =>
  mcpSrc.slice(mcpSrc.indexOf("async function resolveAppModeSwap("), mcpSrc.indexOf("async function backingServerType("));
const swapGate = () =>
  mcpSrc.slice(mcpSrc.indexOf("const appMode = await resolveAppModeSwap("), mcpSrc.indexOf("Virtual xyne-spaces entry"));

describe("automation detection", () => {
  it("gates on the explicit isAutomation flag with the legacy proxy as fallback", () => {
    const gate = helper();
    expect(gate).toContain("runCtx?.isAutomation === true");
    // Sessions dispatched before the flag existed carry only the proxy pair.
    expect(gate).toContain("runCtx?.resolveMentions === true");
    expect(gate).toContain("runCtx?.externalResultCallback");
  });

  it("sets isAutomation on both automation dispatch contexts in webhook.ts", () => {
    // Site 1: the interpose SessionContext. Site 2: the recovery context —
    // which is the one the proxy MISSES for plain-callback automations
    // (no externalResultCallback, no interpose → neither proxy flag is set).
    const matches = webhookSrc.match(/isAutomation: true,/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });
});

describe("entry-stage swap", () => {
  it("removes xyne-spaces entries before any listing is built", () => {
    // The splice targets `entries` (pre-listing), not `data` (post-listing).
    const swap = swapGate();
    expect(swap).toContain("entries.splice(i, 1)");
    expect(swap).not.toContain("data.splice");
  });

  it("keeps the user server when the app token cannot resolve", () => {
    // Swapping without app creds would strip Spaces access entirely and
    // silently break the run — the gate must require both preconditions.
    expect(helper()).toContain("swap: hasAppCreds && hasAppToolsRow");
    expect(swapGate()).toContain("automation app-mode SKIPPED");
  });

  it("checks the bot of the run's agent, not of the run user", () => {
    const swap = helper();
    // The run's app user first, then the session agent's bot (no run context), then the user.
    expect(swap).toContain("runCtx?.spacesAppUserId ||");
    expect(swap).toContain("where: { spacesAppId }, select: { spacesAppUserId: true }");
    expect(swap).toContain("getAppTokenCredentials(appUserId, runCtx)");
    expect(swap).not.toContain("getAppTokenCredentials(userId)");
  });

  it("checks app-tools against the agent's xyne-spaces grants under the swap", () => {
    // The agent config names xyne-spaces; without the alias, the prefilter or the
    // enforcement drops the whole app-tools server and the run has no Spaces tools.
    expect(mcpSrc).toContain('new Map([["xyne-spaces-app-tools", "xyne-spaces"]])');
    const uses = mcpSrc.match(/automationAppSwap \? APP_SWAP_CONFIGURED_AS : undefined/g) ?? [];
    expect(uses.length).toBe(2);
  });

  it("lists app-tools as xyne-spaces and routes xyne-spaces calls back to it under the swap", () => {
    // The runner matches grants and "configured but unresolved" by the type the agent
    // config names, so the swap's server is presented as xyne-spaces …
    expect(mcpSrc).toContain('data[appToolsIdx] = { ...data[appToolsIdx]!, serverType: "xyne-spaces", serverName: "Xyne Spaces" }');
    expect(mcpSrc.indexOf('serverType: "xyne-spaces", serverName: "Xyne Spaces"')).toBeLessThan(
      mcpSrc.indexOf("findUnresolvedConfiguredServers({"),
    );
    // … and its calls and signed write actions run against app-tools again.
    expect(mcpSrc).toContain('return (await resolveAppModeSwap(userId, sessionId, spacesAppId)).swap ? "xyne-spaces-app-tools" : serverType;');
    const reroutes = mcpSrc.match(/serverType = await backingServerType\(serverType, userId, req\.params\.sessionId, spacesAppId\);/g) ?? [];
    expect(reroutes.length).toBe(2);
  });

  it("suppresses the app-token xyne-spaces fallback listing under the swap", () => {
    // Without this gate the fallback re-lists the user server (with app
    // creds) right after the swap removed it, resurrecting the duplicate.
    expect(mcpSrc).toContain("!hasSpacesConnection && !automationAppSwap\n      ? (async () => {");
  });
});

describe("non-automation runs", () => {
  it("reduces app-tools to its app-native tools unconditionally", () => {
    // The old de-dup only removed name collisions with the user server, so
    // whenever xyne-spaces happened to be missing, a HUMAN's run saw the full
    // registry through the bot identity (app creds, no user ACLs). The filter
    // must not depend on the user server being present.
    const filter = mcpSrc.slice(
      mcpSrc.indexOf("if (!automationAppSwap) {"),
      mcpSrc.indexOf("if (strictAgentToolsConfig && sessionAgentTools)"),
    );
    expect(filter).toContain("APP_ONLY_TOOL_NAMES.has(t.name)");
    expect(filter).not.toContain("userToolNames");
  });
});

describe("userOnly tools in app mode", () => {
  it("marks the tools whose handlers require a human session", () => {
    const userOnly = spacesTools.filter((t) => t.userOnly).map((t) => t.name).sort();
    expect(userOnly).toEqual([
      ...["agents", "create", "get", "run", "runs", "schema", "submit", "update", "validate", "variables", "versions", "webhook", "webhook-issue"].map(
        (t) => `spaces-automation-${t}`,
      ),
      // Sends as the desk on a human's behalf through a user-session-only
      // Spaces route, so an automation run cannot reach it.
      "spaces-send-ticket-email",
      "spaces-update-bulk-tickets",
      "spaces-update-ticket",
      "spaces-upload-to-kb",
      "user-send-message",
    ]);
  });

  it("hides them from the app-tools listing and rejects calls", () => {
    // The server always runs in app mode; a listed userOnly tool could only
    // 401. Both the listing filter and the dispatch guard must exist.
    expect(serverSrc).toContain(".filter((t) => !t.userOnly)");
    expect(serverSrc).toContain("if (registryTool.userOnly)");
  });

  it("keeps every appHandler-bearing tool available in app mode", () => {
    for (const t of spacesTools.filter((t) => t.appHandler)) {
      expect(t.userOnly).toBeUndefined();
    }
  });
});

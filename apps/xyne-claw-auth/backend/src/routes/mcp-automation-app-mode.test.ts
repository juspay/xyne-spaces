import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const mcpSrc = readFileSync(resolve(here, "./mcp.ts"), "utf8");
const webhookSrc = readFileSync(resolve(here, "./webhook.ts"), "utf8");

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

  it("never swaps a person's run, whose session may carry an automation's context", () => {
    expect(helper()).toContain("const useAppMode = isAutomationRun && !(await runIsPersonOnly(sessionId));");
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
    expect(mcpSrc).toMatch(/data\[appToolsIdx\] = \{\s*\.\.\.appTools,\s*serverType: "xyne-spaces",\s*serverName: "Xyne Spaces",/);
    expect(mcpSrc.indexOf('serverType: "xyne-spaces", serverName: "Xyne Spaces"')).toBeLessThan(
      mcpSrc.indexOf("findUnresolvedConfiguredServers({"),
    );
    // … and its calls and signed write actions run against app-tools again.
    expect(mcpSrc).toContain('return (await resolveAppModeSwap(userId, sessionId, spacesAppId)).swap ? "xyne-spaces-app-tools" : serverType;');
    const reroutes = mcpSrc.match(/serverType = await backingServerType\(serverType, userId, req\.params\.sessionId, spacesAppId\);/g) ?? [];
    expect(reroutes.length).toBe(2);
  });

  it("honours a tool granted under app-tools' own name, as listing, call and resolution", () => {
    // apps-send-message exists only on app-tools: an agent-owned call run that keeps only the
    // xyne-spaces-aliased grants can never post, and is told app-tools "failed to load".
    expect(mcpSrc).toContain("[...viaAlias, ...(selfFiltered?.tools ?? []).map((t) => t.name)]");
    // claw re-filters the listing by the agent's picks: the alias-listed tool carries its real pick.
    expect(mcpSrc).toContain("selectionKey: `xyne-spaces-app-tools__${t.name}`");
    expect(mcpSrc).toContain(
      'isMcpToolAllowedByAgentConfig(strictAgentToolsConfig, "xyne-spaces-app-tools", "xyne-spaces-app-tools", tool)',
    );
    expect(mcpSrc).toContain('automationAppSwap && data.some((s) => s.serverType === "xyne-spaces") ? ["xyne-spaces-app-tools"] : []');
    // The bot is resolved in the run's own workspace, for listing and calls alike.
    expect(mcpSrc).toContain('entry.serverType === "xyne-spaces-app-tools" ? runCtx?.bot?.workspaceId : undefined');
    expect(mcpSrc).toContain("getSession(sessionId).catch(() => null))?.bot?.workspaceId");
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

  it("refuses a call to a tool the listing hides, once the server that serves it is known", () => {
    const call = mcpSrc.slice(mcpSrc.indexOf("The listing hides these outside an automation"));
    expect(call.slice(0, 500)).toMatch(/serverType === "xyne-spaces-app-tools" &&\s*!APP_ONLY_TOOL_NAMES\.has\(tool\) &&\s*!\(await resolveAppModeSwap\([^)]*\)\)\.swap\s*\) \{\s*res\.status\(403\)/);
  });
});

// Which Spaces tools are userOnly / app-capable is checked next to the tools,
// in xyne-claw-mcp-service (src/servers/xyne-spaces-app-tools-server.test.ts).

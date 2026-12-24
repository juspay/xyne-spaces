import { prisma } from "./db.js";
import { removeToolFromIndexBestEffort, syncToolsToIndexBestEffort } from "./services/tool-index/index.js";
import { AGENT_INTROSPECT_TOOL_DEFS, getAllCustomTools } from "xyne-claw-shared";
import { BUILTIN_TOOL_DESCRIPTIONS } from "xyne-claw-shared/mcp/builtin-tool-descriptions";
import { connectorToolsFor } from "xyne-claw-shared/mcp/connector-tools/index";
import { listSpacesServerTools, SPACES_SERVERS } from "xyne-claw-shared/mcp/spaces-tools/servers";
import { WEBFETCH_SERVER_TYPE, WEBFETCH_TOOLS } from "xyne-claw-shared/mcp/webfetch-tools";
import { ORCHESTRATOR_TOOLS } from "./mcp/adapters/orchestrator.js";
import type { McpToolInfo } from "./mcp/types.js";
import type { Prisma } from "@prisma/client";

import { createLogger } from "./logger.js";
const log = createLogger("tool-sync");

/**
 * Tools claw-auth serves ITSELF for a connector.
 *
 * They are injected into the live /mcp/tools listing (routes/mcp.ts,
 * CUSTOM_TOOL_INJECTIONS) so agents can call them, but the upstream MCP server
 * knows nothing about them — which means a server's own listing never returns
 * them and the catalog drifts from what the agent can actually call. The
 * visible symptom is a tool that works at runtime yet can never be granted in
 * the agent-config picker (and any row seeded by hand gets pruned by the
 * reconcile below).
 *
 * Scoped to github on purpose: the other connectors' custom tools have the
 * same gap, but widening their pickers is a product decision, not a sync fix.
 */
function locallyServedTools(serverType: string): McpToolInfo[] {
  return serverType === "github" ? [...connectorToolsFor(serverType)] : [];
}

/** Live upstream tools plus the locally-served ones, deduped by name. */
function withLocallyServedTools(serverType: string, tools: McpToolInfo[]): McpToolInfo[] {
  const have = new Set(tools.map((t) => t.name));
  return [...tools, ...locallyServedTools(serverType).filter((t) => !have.has(t.name))];
}

/** A listed tool as the catalog stores it. */
type ListedTool = Pick<McpToolInfo, "name" | "description" | "inputSchema">;

/** Built-in listings supply availability. Their descriptions come from the shipped definitions. */
function builtinDescriptions(serverType: string): Map<string, string> | undefined {
  const server = Object.hasOwn(SPACES_SERVERS, serverType) && SPACES_SERVERS[serverType];
  if (server) return new Map(listSpacesServerTools(server).map((t) => [t.name, t.description]));
  if (serverType === WEBFETCH_SERVER_TYPE) return new Map(WEBFETCH_TOOLS.map((t) => [t.name, t.description]));
  if (serverType === "claw-builtin") {
    const descriptions = new Map<string, string>(AGENT_INTROSPECT_TOOL_DEFS.map((t) => [t.slug, t.description]));
    for (const t of ORCHESTRATOR_TOOLS) descriptions.set(t.name, t.description);
    return descriptions;
  }
  if (serverType === "google" || serverType === "microsoft") {
    return new Map(getAllCustomTools().filter((t) => t.source === `custom:${serverType}`).map((t) => [t.slug, t.description]));
  }
  if (Object.hasOwn(BUILTIN_TOOL_DESCRIPTIONS, serverType)) {
    return new Map(Object.entries(BUILTIN_TOOL_DESCRIPTIONS[serverType as keyof typeof BUILTIN_TOOL_DESCRIPTIONS]));
  }
  return undefined;
}

async function upsertServerTools(serverType: string, tools: readonly ListedTool[]): Promise<string[]> {
  const slugs: string[] = [];
  const builtin = builtinDescriptions(serverType);
  const custom = connectorToolsFor(serverType);
  for (const tool of withLocallyServedTools(serverType, [...tools] as McpToolInfo[])) {
    const slug = `${serverType}__${tool.name}`;
    const description = builtin
      ? builtin.get(tool.name) ?? ""
      : custom.find((t) => t.name === tool.name)?.description ?? tool.description;
    slugs.push(slug);
    await prisma.tool.upsert({
      where: { slug },
      create: {
        slug,
        name: tool.name,
        description,
        source: `mcp:${serverType}`,
        inputSchema: tool.inputSchema as Prisma.InputJsonValue,
      },
      update: {
        name: tool.name,
        description,
        inputSchema: tool.inputSchema as Prisma.InputJsonValue,
      },
    });
  }
  return slugs;
}

// Per-server debounce for listings recorded from runs: every run lists its servers, and the
// catalog needs one write per server now and then, not one per run. In-memory: resets on restart.
const RECORD_DEBOUNCE_MS = Number(process.env["MCP_CATALOG_RECONCILE_DEBOUNCE_MS"] ?? 60_000);
const lastRecordedAt = new Map<string, number>();

/**
 * Record a server's tools in the CATALOG (`tool` table), from a listing the data plane made: a
 * run's listing (`prune` false: upsert only, debounced) or a person's signed connection list on
 * the connections screen (`prune` true: also drop rows the server no longer exposes). claw-auth
 * never lists a stored connection itself, so this is how the agent-config picker stays fresh.
 * Best-effort.
 */
export async function recordServerTools(serverType: string, tools: readonly ListedTool[], opts: { prune?: boolean } = {}): Promise<void> {
  // An empty list almost always means a transient list failure, not "zero tools": pruning to
  // empty would wipe the server's catalog on a glitch.
  if (tools.length === 0) return;
  if (!opts.prune && Date.now() - (lastRecordedAt.get(serverType) ?? 0) < RECORD_DEBOUNCE_MS) return;
  lastRecordedAt.set(serverType, Date.now());

  const liveSlugs = await upsertServerTools(serverType, tools);
  if (!opts.prune) {
    syncToolsToIndexBestEffort(liveSlugs);
    log.info(`[tool-sync] recorded ${liveSlugs.length} tools from ${serverType}`);
    return;
  }

  // Prune catalog rows for this server it no longer exposes. (AgentTool links
  // cascade-delete — correct: a removed server tool can't stay selected.)
  // Read slugs before deleteMany (it only returns a count) — the index needs
  // names, or a pruned tool stays searchable but resolves to nothing.
  const doomed = await prisma.tool.findMany({
    where: { source: `mcp:${serverType}`, slug: { notIn: liveSlugs } },
    select: { slug: true },
  });
  const pruned = await prisma.tool.deleteMany({
    where: { source: `mcp:${serverType}`, slug: { notIn: liveSlugs } },
  });
  syncToolsToIndexBestEffort(liveSlugs);
  for (const tool of doomed) removeToolFromIndexBestEffort(tool.slug);
  log.info(`[tool-sync] reconcile ${serverType}: ${liveSlugs.length} live, ${pruned.count} pruned`);
}

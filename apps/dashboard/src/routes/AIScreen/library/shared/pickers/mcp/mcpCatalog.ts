import { deriveMcpCategory, type AgentCategoryId } from '@/services/claw/agentCategory';
import type { McpServer } from '@/services/claw/clawMcpTypes';
import type {
  AvailableTools,
  IntegrationToolEntry,
  ToolboxSelection,
} from '@/services/claw/clawToolsTypes';

export type McpSelection = Required<ToolboxSelection>;

export interface McpCatalogEntry {
  slug: string;
  label: string;
  description: string;
  iconType: string;
  usageCount: number;
  tools: IntegrationToolEntry[];
  server: McpServer | undefined;
  category: AgentCategoryId;
  scope: McpScope;
  selectable: boolean;
}

function metaString(server: McpServer, key: string): string | undefined {
  const value = server.connectorMeta?.[key];
  return typeof value === 'string' && value ? value : undefined;
}

export type McpScope = 'global' | 'personal' | 'built-in' | 'unknown';

export function connectorScope(server: McpServer | undefined): McpScope {
  if (!server) return 'unknown';
  const scope = metaString(server, 'scope');
  if (scope === 'global' || scope === 'personal' || scope === 'built-in') return scope;
  return metaString(server, 'publishStatus') ? 'unknown' : 'built-in';
}

const SCOPE_LABELS = new Map<McpScope, string>([
  ['global', 'Global'],
  ['personal', 'Personal'],
  ['built-in', 'Built-in'],
  ['unknown', 'Unlisted'],
]);

export function scopeLabel(scope: McpScope): string {
  return SCOPE_LABELS.get(scope) ?? 'Unlisted';
}

const SCOPE_HINTS = new Map<McpScope, string>([
  ['global', 'Added by someone here and approved for the whole workspace.'],
  ['personal', 'Added by one person — only they can see it.'],
  ['built-in', 'Ships with Xyne. Everyone can see it, though it may still need a key.'],
  ['unknown', 'This connector has no publish scope recorded.'],
]);

export function scopeHint(scope: McpScope): string {
  return SCOPE_HINTS.get(scope) ?? 'This connector has no publish scope recorded.';
}

/** A connector the tool catalog leaves out: a custom one no admin has approved yet, so without tools. */
export function unapprovedEntry(server: McpServer): McpCatalogEntry {
  return {
    slug: server.type,
    label: server.name,
    description: server.description ?? '',
    iconType: server.type,
    usageCount: 0,
    tools: [],
    server,
    category: deriveMcpCategory(server),
    scope: connectorScope(server),
    selectable: false,
  };
}

export function buildMcpCatalog(
  availableTools: AvailableTools | null,
  servers: readonly McpServer[],
): McpCatalogEntry[] {
  if (!availableTools) return [];
  const serverByType = new Map(servers.map(server => [server.type, server]));

  return availableTools.integrations
    .filter(integration => integration.kind === 'mcp')
    .map(integration => {
      const server = serverByType.get(integration.slug);
      const tools = [...integration.readTools, ...integration.writeTools];
      return {
        slug: integration.slug,
        label: integration.label,
        description: server?.description ?? '',
        iconType: integration.slug,
        usageCount: integration.usageCount,
        tools,
        server,
        category: server ? deriveMcpCategory(server) : 'other',
        // Spaces has no connector to list: every run has it.
        scope: server ? connectorScope(server) : 'built-in',
        selectable: tools.length > 0,
      };
    });
}

/**
 * The `tools.direct` key for one tool, server-scoped as claw v3 writes it
 * (`<serverType>__<tool>`): `xyne-spaces` and `xyne-spaces-app-tools` publish
 * the same tool names, so a bare name would grant both.
 */
export function toolSelectionKey(entry: McpCatalogEntry, tool: IntegrationToolEntry): string {
  if (tool.slug.includes('__')) return tool.slug;
  return `${entry.slug}__${tool.name}`;
}

/** Rewrites legacy bare names into per-server keys, so unticking one server keeps the others. */
function expandLegacyNames(
  catalog: readonly McpCatalogEntry[],
  direct: readonly string[],
  names: readonly string[],
): string[] {
  const legacy = new Set(names.filter(name => direct.includes(name)));
  if (legacy.size === 0) return [...direct];
  const scoped = catalog.flatMap(entry =>
    entry.tools.filter(tool => legacy.has(tool.name)).map(tool => toolSelectionKey(entry, tool)),
  );
  return [...new Set([...direct.filter(key => !legacy.has(key)), ...scoped])];
}

/** `tools.direct` keys no catalog tool answers to, e.g. a server whose tools never synced. */
export function unlistedDirectKeys(
  catalog: readonly McpCatalogEntry[],
  selection: ToolboxSelection,
): string[] {
  const known = new Set(
    catalog.flatMap(entry =>
      entry.tools.flatMap(tool => [toolSelectionKey(entry, tool), tool.name]),
    ),
  );
  return selection.direct.filter(key => !known.has(key));
}

export function isToolSelected(
  selection: ToolboxSelection,
  entry: McpCatalogEntry,
  tool: IntegrationToolEntry,
): boolean {
  if (selection.direct.includes(toolSelectionKey(entry, tool))) return true;
  // A legacy bare name grants the tool on every server that publishes it.
  return selection.direct.includes(tool.name);
}

export function selectedTools(
  selection: ToolboxSelection,
  entry: McpCatalogEntry,
): IntegrationToolEntry[] {
  return entry.tools.filter(tool => isToolSelected(selection, entry, tool));
}

export function isEntryEnabled(selection: ToolboxSelection, entry: McpCatalogEntry): boolean {
  return entry.tools.some(tool => isToolSelected(selection, entry, tool));
}

export function setToolsSelected(
  catalog: readonly McpCatalogEntry[],
  selection: ToolboxSelection,
  entry: McpCatalogEntry,
  tools: readonly IntegrationToolEntry[],
  next: boolean,
): McpSelection {
  const base: McpSelection = {
    subagents: selection.subagents,
    direct: selection.direct,
    custom: selection.custom,
  };
  if (tools.length === 0) return base;

  const touched = new Set(tools.map(tool => toolSelectionKey(entry, tool)));
  const direct = expandLegacyNames(
    catalog,
    base.direct,
    tools.map(tool => tool.name),
  );
  const rest = direct.filter(key => !touched.has(key));
  return { ...base, direct: next ? [...rest, ...touched] : rest };
}

export function enableEntry(
  catalog: readonly McpCatalogEntry[],
  selection: ToolboxSelection,
  entry: McpCatalogEntry,
  tools?: readonly IntegrationToolEntry[],
): McpSelection {
  const target = tools && tools.length > 0 ? tools : entry.tools;
  return setToolsSelected(catalog, selection, entry, target, true);
}

export function disableEntry(
  catalog: readonly McpCatalogEntry[],
  selection: ToolboxSelection,
  entry: McpCatalogEntry,
): McpSelection {
  return setToolsSelected(catalog, selection, entry, entry.tools, false);
}

export function humanizeToolName(name: string): string {
  return name.replace(/[_-]+/g, ' ').replace(/^[a-z]/, char => char.toUpperCase());
}

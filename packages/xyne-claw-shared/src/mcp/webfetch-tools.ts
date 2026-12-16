/**
 * The webfetch tools' definitions (server type `mcp-builtin`), apart from the fetch pipeline
 * (webfetch.ts), so claw-auth can list them without loading it.
 */

export const WEBFETCH_SERVER_TYPE = "mcp-builtin";
/** The group the tools are listed in: the same as claw-auth's own tools, so their names don't change. */
export const WEBFETCH_SERVER_NAME = "Built-in";

// Slug under which webfetch is catalogued as a System Tool (source
// `custom:webfetch`). The DB `tool` row (see the add_webfetch_system_tool
// migration), the customGroups slug the frontend writes into `tools.custom[]`,
// and the runtime's `selectionKey` match must all use THIS exact value.
export const WEBFETCH_SELECTION_KEY = "webfetch";

export interface WebfetchTool {
  name: "webfetch" | "webfetch_high_limit";
  description: string;
  inputSchema: Record<string, unknown>;
  selectionKey: string;
}

export const WEBFETCH_TOOLS: readonly WebfetchTool[] = [
  {
    name: "webfetch",
    description:
      "Fetch an external URL and return its content as clean markdown text. " +
      "Uses Mozilla Readability for article extraction and Turndown for HTML→markdown conversion. " +
      "Only use for URLs outside Xyne Spaces (e.g. external links from messages which are not accessible from other subagents). " +
      "Do NOT use for Xyne Spaces internal URLs — use the spaces-* tools instead.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The URL to fetch" },
      },
      required: ["url"],
    },
    // Listed under "System Tools" (custom:webfetch), so selection lands in
    // `tools.custom[]` by slug, not in `tools.direct[]` by name. The runtime
    // gates this direct tool against tools.custom via selectionKey — see the
    // directTools branch in xyne-claw/src/routes/run.ts.
    selectionKey: WEBFETCH_SELECTION_KEY,
  },
  {
    name: "webfetch_high_limit",
    description:
      "Fetch an external URL like webfetch, but for LARGE resources: returns up to ~25MB (vs webfetch's 80K chars). " +
      "Use when fetching big data files — directory dumps, large JSON/CSV/API responses — where the entry you need may sit deep in the body. " +
      "The result is saved to a file you can read/grep. Prefer plain webfetch for normal pages; this variant is slower and heavier.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The URL to fetch" },
      },
      required: ["url"],
    },
    selectionKey: "webfetch_high_limit",
  },
];

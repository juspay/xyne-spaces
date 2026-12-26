/**
 * Saved tool results, by name: an MCP or tool result too big to show is kept whole at the
 * data plane (tool-output.ts), and the model pages or searches it with these two tools.
 * The name is the only handle; there is no file for it, and the data plane resolves it for
 * this run's conversation only (its files.rs). Pages and matches come back as references.
 */

import { Type } from "@sinclair/typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { currentDataPlaneRun, grepFiles, readFileLines, requireRun, sealArgsFor } from "./data-plane.js";

export const SAVED_RESULT_READ = "saved_result_read";
export const SAVED_RESULT_GREP = "saved_result_grep";
export const SAVED_RESULT_TOOL_NAMES = [SAVED_RESULT_READ, SAVED_RESULT_GREP] as const;

const DEFAULT_GREP_LIMIT = 100;

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: undefined });

const readTool: ToolDefinition = {
  name: SAVED_RESULT_READ,
  label: "Read saved result",
  description:
    "Read lines of a saved tool result by its name (from a 'full result saved as …' notice). " +
    "Use offset and limit to page through it; the reply says where to continue.",
  parameters: Type.Object({
    name: Type.String({ description: "The saved result's name, exactly as the notice gave it." }),
    offset: Type.Optional(Type.Integer({ minimum: 1, description: "First line to read (1-based)." })),
    limit: Type.Optional(Type.Integer({ minimum: 1, description: "How many lines to read." })),
  }),
  async execute(_toolCallId, params) {
    const p = params as { name: string; offset?: number; limit?: number };
    const page = await readFileLines(requireRun(), p.name, p.offset, p.limit);
    const start = Math.max(1, p.offset ?? 1);
    if (!page.page && page.totalLines > 0) throw new Error(`Offset ${start} is beyond the end of ${p.name} (${page.totalLines} lines)`);
    let out = page.page?.marker ?? "";
    if (page.nextOffset) out += `\n\n[Showing lines ${start}-${page.lastLine} of ${page.totalLines}. Use offset=${page.nextOffset} to continue.]`;
    if (page.clipped) out += `\n[Some lines longer than 500 characters were cut.]`;
    return text(out);
  },
} as ToolDefinition;

const grepTool: ToolDefinition = {
  name: SAVED_RESULT_GREP,
  label: "Search saved results",
  description:
    "Search saved tool results for a pattern (a regular expression unless literal). " +
    "Give names to search those; leave them out to search every result saved in this conversation. " +
    "Matches are shown as `name:line: text`, context lines as `name-line- text`.",
  parameters: Type.Object({
    pattern: Type.String({ description: "What to look for." }),
    names: Type.Optional(Type.Array(Type.String(), { description: "Saved results to search; all of them when left out." })),
    ignoreCase: Type.Optional(Type.Boolean()),
    literal: Type.Optional(Type.Boolean({ description: "Match the pattern as plain text." })),
    context: Type.Optional(Type.Integer({ minimum: 0, description: "Lines of context around each match." })),
    limit: Type.Optional(Type.Integer({ minimum: 1, description: `At most this many matches (default ${DEFAULT_GREP_LIMIT}).` })),
  }),
  async execute(_toolCallId, params) {
    const p = params as { pattern: string; names?: string[]; ignoreCase?: boolean; literal?: boolean; context?: number; limit?: number };
    const run = requireRun();
    const limit = p.limit ?? DEFAULT_GREP_LIMIT;
    // No names: the data plane searches every result saved in this conversation itself.
    const r = await grepFiles(
      run,
      p.names?.length ? p.names.map((name) => ({ file: name, label: name })) : "all",
      {
        pattern: p.pattern,
        ...(p.ignoreCase ? { ignoreCase: true } : {}),
        ...(p.literal ? { literal: true } : {}),
        ...(p.context ? { context: p.context } : {}),
        limit,
      },
    );
    if (!r.output) return text("No matches found");
    let out = r.output.marker;
    if (r.truncated || r.matches >= limit) out += `\n[Truncated: ${limit} matches limit]`;
    if (r.clipped) out += "\n[Truncated: some lines truncated]";
    return text(out);
  },
} as ToolDefinition;

/** The two saved-result tools, for a session's custom tools. */
export function createSavedResultTools(): ToolDefinition[] {
  // The data plane seals the pattern the model writes, and opens it for the search.
  if (currentDataPlaneRun()) sealArgsFor(SAVED_RESULT_GREP, { type: "object", properties: { pattern: { type: "string" } } });
  return [readTool, grepTool];
}

/**
 * Shared tool-output guards, used by BOTH the MCP wrapper (mcp.ts) and the
 * custom/sandbox tool wrapper (agent.ts). Two concerns:
 *
 *  1. Spill-to-file for over-large output. pi-coding-agent promotes over-large
 *     output to a temp file for its OWN built-in tools (bash/read/grep/...), but
 *     MCP and custom tools take the `customTools` path and never reach that
 *     layer. Without this, a sandbox grep or an MCP `list_resources` returning
 *     tens of MB blows the model's context window in a single turn (observed:
 *     euler/codex runs going empty after a heavy investigation). We store the
 *     full result as a data-plane reference, save it by name, and hand the model
 *     a small preview plus the name, so NOTHING is lost — it can page or search
 *     it with saved_result_read / saved_result_grep (at the data plane) or
 *     re-call the tool with narrower filters.
 *
 *     The spilled file MUST be line-structured. pi-coding-agent's built-in
 *     `read` tool paginates by LINE (offset/limit are line numbers) with a
 *     ~50KB per-line cap, and `grep` is line-oriented too. A tool that returns
 *     minified JSON on a SINGLE physical line (e.g. a 422KB one-line MCP result)
 *     therefore cannot be paged or grepped at all — the model can only ever see
 *     the first ~50KB and can never parse/count/pivot the rest. `lineifyForSpill`
 *     reflows such output (JSON → JSON-Lines / pretty-print, otherwise hard-wrap)
 *     BEFORE it is written, so the spilled file is always paginable. See F1 in
 *     the Pi-Alerts architecture review.
 *
 *  2. NUL / control-byte stripping. Postgres `jsonb` rejects U+0000, and control
 *     bytes from binary-ish tool output both bloat context and break the
 *     downstream invocation persistence. Stripped before anything stores them.
 */

import { randomUUID } from "node:crypto";
import { metric } from "./metrics.js";

import { createLogger } from "./logger.js";
import { siftRef, siftToolResult, type SiftOutcome } from "./result-sift.js";
import { putTexts, requireRun, saveFile, type DataPlaneRun, type ToolCallResult } from "./data-plane.js";
import { SAVED_RESULT_GREP, SAVED_RESULT_READ } from "./saved-result-tools.js";
import { currentRunMessages, currentRunTask } from "./run-context.js";
import { currentToolCall } from "./tool-call-context.js";
const log = createLogger("tool-output");

export const TOOL_RESULT_INLINE_CAP_BYTES = Number(process.env["XYNE_CLAW_TOOL_RESULT_INLINE_CAP_BYTES"] ?? 128 * 1024);
export const TOOL_RESULT_PREVIEW_BYTES = 16 * 1024;

// Maximum characters allowed on a single physical line in a spilled file.
// pi-coding-agent's built-in `read` paginates by line and caps a single line at
// ~50KB, and `grep` returns whole matching lines; a minified 422KB one-liner is
// therefore unreadable. We reflow any line longer than this before writing so
// the spilled file is always paginable/greppable. Well under pi's 50KB line cap
// and large enough that one JSON record almost always fits on one line.
export const SPILL_MAX_LINE_CHARS = Number(process.env["XYNE_CLAW_SPILL_MAX_LINE_CHARS"] ?? 4 * 1024);

/** Strip NUL + other C0 control chars (keep tab, newline, carriage-return). */
export function stripControlChars(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

/** Break any physical line longer than `width` into `width`-sized chunks. */
function hardWrapLongLines(text: string, width: number): string {
  if (width <= 0) return text;
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (line.length <= width) {
      out.push(line);
      continue;
    }
    for (let i = 0; i < line.length; i += width) {
      out.push(line.slice(i, i + width));
    }
  }
  return out.join("\n");
}

/**
 * Reflow spill content so no physical line exceeds `maxLineChars`, making it
 * safe for the line-oriented `read`/`grep` tools.
 *
 *  - JSON array  → JSON-Lines (one element per line) so the model can page,
 *    grep, and count records.
 *  - JSON object → 2-space pretty-print so keys are addressable by line.
 *  - anything else (incl. JSON that still has an over-long line, e.g. a giant
 *    string value) → hard-wrap the long lines.
 *
 * No-ops (returns the input unchanged) when every line is already within
 * `maxLineChars`, so it is idempotent and cheap for already-structured output.
 * Never throws — on any parse/reserialization failure it falls back to a plain
 * hard-wrap so a spill is never lost.
 */
export function lineifyForSpill(content: string, maxLineChars: number = SPILL_MAX_LINE_CHARS): string {
  // Only worth touching when a pathologically long physical line exists.
  const hasLongLine = content.split("\n").some((l) => l.length > maxLineChars);
  if (!hasLongLine) return content;

  const trimmed = content.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const jsonl = parsed.map((el) => JSON.stringify(el)).join("\n");
        return hardWrapLongLines(jsonl, maxLineChars);
      }
      if (parsed && typeof parsed === "object") {
        return hardWrapLongLines(JSON.stringify(parsed, null, 2), maxLineChars);
      }
      // primitive JSON (number/string/bool) — just wrap.
    } catch {
      // Not valid JSON despite the leading bracket — fall through to hard-wrap.
    }
  }
  return hardWrapLongLines(content, maxLineChars);
}

/**
 * If `rawContent` is over the inline cap, store it as a data-plane reference saved by name
 * (`<category>-<toolName>-<ts>-<id>`, saved-result-tools.ts) and return a preview + that name.
 * Otherwise return it unchanged.
 *
 * `outputBaseDir` is no longer used: results are saved at the data plane by name, not
 * under a directory. Kept until its callers (agent.ts, mcp.ts, subagent-tools.ts) drop it.
 *
 * Always strips control bytes first, then line-structures the payload via
 * `lineifyForSpill` so the spilled file is paginable by the line-oriented
 * read/grep tools. When the result can't be saved, falls back to an inline head
 * with a clear truncation note rather than dropping silently. Outside a
 * data-plane run, an oversized result is an error (every agent run has one).
 */

async function siftIntoContext(
  outputBaseDir: string,
  category: string,
  toolName: string,
  clean: string,
  cap: number,
): Promise<string | null> {
  const call = currentToolCall();
  const outcome = await siftToolResult({
    toolName,
    content: clean,
    task: currentRunTask(),
    // R1: the classifier sees the conversation so far and this call's args,
    // not just the latest message.
    messages: currentRunMessages(),
    ...(call ? { args: call.args } : {}),
    charBudget: cap,
  }).catch(() => null);
  if (!outcome) return null;

  const safeCategory = safeName(category);
  const safeTool = safeName(toolName);
  const run = requireRun();
  let name: string;
  try {
    name = await saveText(run, category, toolName, lineifyForSpill(clean));
  } catch (err) {
    log.warn(`[tool-output] ${safeCategory}/${safeTool} sift skipped — full result could not be saved: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }

  metric.count("tool_output_sifted", { category: safeCategory, tool: safeTool });
  log.info(
    `[tool-output] ${safeCategory}/${safeTool} sifted ${outcome.total} → ${outcome.kept} items, ` +
    `${outcome.charsBefore}b → ${outcome.charsAfter}b (saved as ${name})`,
  );
  return siftNotice(outcome, name);
}

const safeName = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");

/**
 * Save reference `ref` at the data plane under a new name, `<category>-<tool>-<stamp>-<id>`;
 * returns the name, the model's only handle on it (saved-result-tools.ts).
 */
async function saveResult(category: string, toolName: string, ref: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = `${safeName(category)}-${safeName(toolName)}-${stamp}-${randomUUID().slice(0, 8)}`;
  await saveFile(requireRun(), ref, name);
  return name;
}

/** Store `text` as a reference at the data plane and save it by name; returns the name. */
async function saveText(run: DataPlaneRun, category: string, toolName: string, text: string): Promise<string> {
  const [full] = await putTexts(run, [text]);
  return saveResult(category, toolName, full!.ref);
}

function siftNotice(outcome: SiftOutcome, name: string): string {
  return [
    `[Relevance filter: showing ${outcome.kept} of ${outcome.total} items from this result — the ones relevant to the user's request. ` +
      `The other ${outcome.total - outcome.kept} were left out to save context, NOT because they don't exist: ` +
      `counts and totals must use ${outcome.total}, not ${outcome.kept}.`,
    `The complete, unfiltered result is saved as "${name}": use ${SAVED_RESULT_READ} or ${SAVED_RESULT_GREP} with that name if you need an item that isn't shown.]`,
    ``,
    outcome.text,
  ].join("\n");
}

function spillNotice(chars: number, name: string, previewChars: number, preview: string): string {
  return [
    `[Tool returned ${chars} chars — full result saved as "${name}".`,
    `Only the first ${previewChars} of ${chars} chars are shown below. Do not answer from this preview alone:`,
    `page it with ${SAVED_RESULT_READ} (name, offset, limit) or search it with ${SAVED_RESULT_GREP} for what you need before you answer.`,
    `If you're looking for specific entries, consider re-calling the tool with narrower filters.]`,
    ``,
    `## Preview (first ${previewChars} chars)`,
    preview,
  ].join("\n");
}

export async function promoteIfOversized(
  outputBaseDir: string,
  category: string,
  toolName: string,
  rawContent: string,
  // Optional per-call inline cap. Defaults to TOOL_RESULT_INLINE_CAP_BYTES.
  inlineCapBytes?: number,
): Promise<string> {
  const cap = inlineCapBytes ?? TOOL_RESULT_INLINE_CAP_BYTES;
  const clean = stripControlChars(rawContent);
  // Sifting happens only when the call asks for it (the `sift` tool param).
  // Only one pass sifts: an MCP result goes through
  // this function twice (mcp.ts, then the custom-tool wrapper).
  const call = currentToolCall();
  const siftWanted = call?.sift === true;
  if (siftWanted && !call?.sifted) {
    const sifted = await siftIntoContext(outputBaseDir, category, toolName, clean, cap);
    if (sifted) {
      if (call) call.sifted = true;
      return sifted;
    }
  }
  if (clean.length <= cap) return clean;
  // Reflow to line-structured form so the spilled file is readable/greppable by
  // the line-oriented read/grep tools (a minified single-line JSON payload is
  // otherwise unusable — see lineifyForSpill / F1).
  const lined = lineifyForSpill(clean);
  const previewBytes = TOOL_RESULT_PREVIEW_BYTES;
  const safeCategory = safeName(category);
  const safeTool = safeName(toolName);
  const run = requireRun();
  let name: string;
  try {
    name = await saveText(run, category, toolName, lined);
  } catch (err) {
    const truncated = lined.slice(0, cap);
    return [
      `[Tool returned ${clean.length} chars — full result could not be saved:`,
      `   ${err instanceof Error ? err.message : String(err)}`,
      `   Showing only the first ${cap} chars; the tail was dropped.]`,
      ``,
      truncated,
    ].join("\n");
  }
  const preview = lined.slice(0, previewBytes);
  metric.count("tool_output_spill", { category: safeCategory, tool: safeTool });
  metric.observe("tool_output_spill_bytes", clean.length, { category: safeCategory, tool: safeTool });
  log.info(`[tool-output] ${safeCategory}/${safeTool} result ${clean.length}b → saved as ${name} (cap ${cap}b)`);
  return spillNotice(clean.length, name, previewBytes, preview);
}

/**
 * The text the model gets for an MCP result held at the data plane (data-plane.ts
 * callTool), with promoteIfOversized's wording: the result's marker when it fits; else the
 * whole result saved by name (for saved_result_read / saved_result_grep) and a preview. With
 * sift asked, the relevant items and the saved whole.
 */
export async function dataPlaneResultText(outputBaseDir: string, category: string, toolName: string, result: Pick<ToolCallResult, "inline" | "spilled" | "sift" | "chars">): Promise<string> {
  const run = requireRun();
  const safeCategory = safeName(category);
  const safeTool = safeName(toolName);
  const save = (ref: string) => saveResult(category, toolName, ref);

  const call = currentToolCall();
  if (call?.sift === true && !call.sifted && result.sift) {
    const outcome = await siftRef({
      run,
      toolName,
      ref: result.sift.clean,
      task: currentRunTask(),
      messages: currentRunMessages(),
      ...(call.args !== undefined ? { args: call.args } : {}),
      charBudget: TOOL_RESULT_INLINE_CAP_BYTES,
    }).catch(() => null);
    if (outcome) {
      call.sifted = true;
      const name = await save(result.sift.full.ref);
      metric.count("tool_output_sifted", { category: safeCategory, tool: safeTool });
      return siftNotice(outcome, name);
    }
  }
  if (result.inline) return result.inline.marker;
  if (!result.spilled) return "";
  const name = await save(result.spilled.full.ref);
  const chars = result.chars ?? result.spilled.full.facts.chars;
  metric.count("tool_output_spill", { category: safeCategory, tool: safeTool });
  metric.observe("tool_output_spill_bytes", chars, { category: safeCategory, tool: safeTool });
  return spillNotice(chars, name, result.spilled.preview.facts.chars, result.spilled.preview.marker);
}

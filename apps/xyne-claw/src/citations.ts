/**
 * In-process citation routing.
 *
 * Tools (via the MCP HTTP client in `mcp.ts`) call `recordCitations` keyed by
 * the pi-coding-agent toolCallId. The agent loop's `tool_execution_end`
 * handler calls `takeCitations` to attach them to the recorded ToolInvocation
 * before it's sent back to claw-auth in the webhook callback payload.
 *
 * Subagents call `takeCitations` for each child invocation, accumulate them,
 * and re-record under the wrapper invocation's toolCallId so the parent
 * agent's loop sees a single aggregated set on its top-level invocation.
 *
 * The same store also carries an out-of-band `debug` payload (currently the
 * Vespa YQL from kb-search / spaces-search). It rides the same lifecycle —
 * record on tool return, take on tool_execution_end, pin onto the persisted
 * ToolInvocation — but never reaches the model.
 *
 * An MCP tool's citations and debug come sealed (SealedJson): carried as they are,
 * opened by claw-auth where it receives the invocation, which also stamps their icon keys.
 */
import type { Citation, SealedJson } from "xyne-claw-shared";
import { citationIconKey, isSealedJson } from "xyne-claw-shared";
import { callKey, currentDataPlaneRun, type DataPlaneRun } from "./data-plane.js";

/** A citation as the runtime holds it: its own, or an MCP tool's, sealed. */
export type HeldCitation = Citation | SealedJson;
/** Debug metadata as the runtime holds it: its own, or an MCP tool's, sealed. */
export type HeldDebug = Record<string, unknown> | SealedJson;

interface Held {
  citations: Map<string, HeldCitation[]>;
  debug: Map<string, HeldDebug>;
}

/** Per run, by callKey: this process holds several runs at once. */
const heldByRun = new WeakMap<object, Held>();
const OUTSIDE_A_RUN = {};

function held(run: object = currentDataPlaneRun() ?? OUTSIDE_A_RUN): Held {
  let store = heldByRun.get(run);
  if (!store) heldByRun.set(run, (store = { citations: new Map(), debug: new Map() }));
  return store;
}

/**
 * Stamp each citation with its lightweight brand-icon KEY (gmail/gcal/gdrive/
 * spaces) if not already set. Single chokepoint: every tool-emitted citation
 * flows through recordCitations (both direct MCP tools and subagent-propagated
 * ones). We persist only this tiny key — claw-auth re-attaches the actual
 * `data:` SVG URI at the send boundary (`hydrateCitationIcons`), so the heavy
 * icon bytes never hit the DB. Adding a new source's icon is a one-file change
 * in xyne-claw-shared's CITATION_ICONS.
 */
function stampIconKeys(citations: HeldCitation[]): void {
  for (const c of citations) {
    if (isSealedJson(c)) continue;
    if (!c.iconKey) {
      const key = citationIconKey(c);
      if (key) c.iconKey = key;
    }
  }
}

export function recordCitations(toolCallId: string, citations: HeldCitation[] | undefined): void {
  if (!toolCallId || !citations || citations.length === 0) return;
  stampIconKeys(citations);
  const store = held().citations;
  const existing = store.get(callKey(toolCallId));
  if (existing) {
    existing.push(...citations);
  } else {
    store.set(callKey(toolCallId), [...citations]);
  }
}

export function takeCitations(toolCallId: string): HeldCitation[] | undefined {
  if (!toolCallId) return undefined;
  const store = held().citations;
  const found = store.get(callKey(toolCallId));
  if (!found) return undefined;
  store.delete(callKey(toolCallId));
  return found.length > 0 ? found : undefined;
}

/**
 * Stash an arbitrary debug-metadata blob against a tool call. Today only
 * kb-search and spaces-search populate this — both with the Vespa YQL +
 * bound query params under `{ payloads: [...] }`. Multiple calls to the
 * same toolCallId shallow-merge (last-write-wins per top-level key); typical
 * MCP flow is exactly one record per call, so collisions are rare.
 */
export function recordDebug(toolCallId: string, debug: HeldDebug | undefined): void {
  if (!toolCallId || !debug || Object.keys(debug).length === 0) return;
  const store = held().debug;
  const existing = store.get(callKey(toolCallId));
  // Sealed debug can't be merged into: the latest replaces it.
  if (existing && !isSealedJson(existing) && !isSealedJson(debug)) {
    store.set(callKey(toolCallId), { ...existing, ...debug });
  } else {
    store.set(callKey(toolCallId), { ...debug });
  }
}

export function takeDebug(toolCallId: string): HeldDebug | undefined {
  if (!toolCallId) return undefined;
  const store = held().debug;
  const found = store.get(callKey(toolCallId));
  if (!found) return undefined;
  store.delete(callKey(toolCallId));
  return Object.keys(found).length > 0 ? found : undefined;
}

/** A tool call's citations and debug as held in `run`, without taking them (data-plane.ts sealToolEnd seals copies for the card). */
export function heldFor(run: DataPlaneRun, toolCallId: string): { citations?: HeldCitation[]; debug?: HeldDebug } {
  const store = held(run);
  const citations = store.citations.get(callKey(toolCallId));
  const debug = store.debug.get(callKey(toolCallId));
  return { ...(citations?.length ? { citations } : {}), ...(debug ? { debug } : {}) };
}

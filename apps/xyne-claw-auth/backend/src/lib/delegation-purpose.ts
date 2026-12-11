/**
 * What a Spaces delegation token may be USED FOR. The token binds to one
 * request (spaces-delegation.ts); its `prp` claim says what the call is for —
 * without checking it, a token minted to start a chat turn works on every
 * delegation route it can reach.
 *
 * WARN MODE on purpose: not every Spaces caller mints a purpose yet, and
 * enforcing now would 401 them. The `[delegation-purpose]` warnings are the
 * promotion evidence; flipping `mode: "enforce"` is a one-line change. A route
 * with no entry in the table is not checked at all — a gap, not a pass.
 */

import { createLogger } from "../logger.js";

const log = createLogger("delegation-purpose");

/**
 * Purposes the canonical run-start contract accepts.
 *
 * `chat` is an interactive turn. The two prefixed forms carry an id of the
 * thing that authorised the run, so a token minted for one automation cannot
 * start a run for another: `automation:<automationId>`, `call-ai:<callId>`.
 */
export const RUN_START_PURPOSES: readonly string[] = ["chat"];
export const RUN_START_PURPOSE_PREFIXES: readonly string[] = ["automation:", "call-ai:"];

/** A route's purpose requirement: exact values, prefixed values, or both. */
export interface PurposeRule {
  exact: readonly string[];
  prefixes: readonly string[];
}

/**
 * Route -> what a delegation on it may claim.
 *
 * Keyed `METHOD /path`, matched exactly after the API base is stripped. Only
 * routes with a decided contract appear; everything else is UNCHECKED and says
 * so in `describeCoverage()` rather than silently passing as if it were fine.
 */
const RULES: ReadonlyMap<string, PurposeRule> = new Map([
  ["POST /claw/api/v2/runs", { exact: RUN_START_PURPOSES, prefixes: RUN_START_PURPOSE_PREFIXES }],
  // The legacy run-start the Spaces backend calls. It folds into the canonical
  // endpoint above, and apps/backend already declares `chat` on it
  // (clawAgentService extractUserIdHeader), so the warn logs for this route are
  // what confirm the upstream minting works BEFORE the fold — rather than
  // discovering it the day the route moves.
  ["POST /claw/api/v1/run/stream", { exact: RUN_START_PURPOSES, prefixes: RUN_START_PURPOSE_PREFIXES }],
  // T-08, where a run's output is read. Same purposes as the start: a client
  // that may begin a chat turn may watch it.
  ["GET /claw/api/v2/conversations/events", { exact: RUN_START_PURPOSES, prefixes: RUN_START_PURPOSE_PREFIXES }],
  // Cancel, which the Spaces backend calls for a chat run
  // (apps/backend agentProgressService). T-02 accepts `chat`.
  ["POST /claw/api/v1/agent-chat/chat/cancel", { exact: ["chat"], prefixes: [] }],
]);

/**
 * Routes whose rule is keyed on a path with parameters in it.
 *
 * `METHOD /path` matching is exact, so a route with an `:id` or `:slug` in it
 * needs its parameters collapsed before the lookup. Kept as an explicit list of
 * patterns rather than a generic matcher: a loose matcher that accidentally
 * matched a route would silently start requiring a purpose on it.
 */
const PARAMETERISED: ReadonlyArray<{ re: RegExp; key: string }> = [
  { re: /^\/claw\/api\/v2\/conversations\/[^/]+\/events$/, key: "/claw/api/v2/conversations/events" },
  { re: /^\/claw\/api\/v1\/agent-chat\/[^/]+\/chat\/cancel$/, key: "/claw/api/v1/agent-chat/chat/cancel" },
];

/** Collapse a path's parameters onto the key its rule is stored under. */
export function ruleKeyForPath(path: string): string {
  const p = normalizePath(path);
  for (const { re, key } of PARAMETERISED) if (re.test(p)) return key;
  return p;
}

export type PurposeVerdict =
  | { ok: true; checked: boolean }
  | { ok: false; reason: "missing" | "not-allowed"; expected: PurposeRule };

/** Does `purpose` satisfy `rule`? */
export function purposeSatisfies(rule: PurposeRule, purpose: string | undefined): boolean {
  if (!purpose) return false;
  if (rule.exact.includes(purpose)) return true;
  return rule.prefixes.some((p) => purpose.startsWith(p) && purpose.length > p.length);
}

/**
 * Check a delegation's purpose against the route it arrived on.
 *
 * `checked: false` means this route has no rule yet — reported, never treated
 * as approval.
 */
export function checkDelegationPurpose(args: {
  method: string;
  path: string;
  purpose: string | undefined;
}): PurposeVerdict {
  const rule = RULES.get(`${args.method.toUpperCase()} ${ruleKeyForPath(args.path)}`);
  if (!rule) return { ok: true, checked: false };
  if (!args.purpose) return { ok: false, reason: "missing", expected: rule };
  if (!purposeSatisfies(rule, args.purpose)) return { ok: false, reason: "not-allowed", expected: rule };
  return { ok: true, checked: true };
}

/** Drop the query string and any trailing slash so a rule matches one route. */
export function normalizePath(path: string): string {
  const withoutQuery = path.split("?")[0] ?? "";
  return withoutQuery.length > 1 ? withoutQuery.replace(/\/+$/, "") : withoutQuery;
}

/**
 * Report a purpose failure. Identifies the CALLER well enough to find and fix
 * it — route, the user the token names, and the key that signed it — and
 * deliberately logs no token, no body and no claim beyond the purpose itself,
 * which is the value under test.
 */
export function reportPurposeFailure(args: {
  method: string;
  path: string;
  purpose: string | undefined;
  verdict: Extract<PurposeVerdict, { ok: false }>;
  userId: string;
  keyId: string;
  mode: "warn" | "enforce";
}): void {
  const allowed = [...args.verdict.expected.exact, ...args.verdict.expected.prefixes.map((p) => `${p}*`)].join(" | ");
  const what =
    args.verdict.reason === "missing"
      ? "carries no purpose"
      : `carries purpose "${args.purpose ?? ""}", which this route does not accept`;
  log.warn(
    `[delegation-purpose] ${args.mode}: delegation ${what} — ${args.method.toUpperCase()} ${normalizePath(args.path)} ` +
      `user=${args.userId} kid=${args.keyId} expected=${allowed}` +
      (args.mode === "warn" ? " — allowed through (upstream minting pending)" : ""),
  );
}

/**
 * Whether a failure should REJECT. Flipping this to "enforce" is the promotion,
 * and it is gated on the Spaces backend minting purposes first.
 */
export const PURPOSE_MODE: "warn" | "enforce" = "warn";

/**
 * The closed set of classes an error column holds (AgentRun.error and lastRetryReason,
 * ScheduledJobRun.error, ArtifactAppAgentRun.error): error text never reaches them, only the
 * class. The on-call vocabulary of mcp/adapters/agent-diagnostics.ts, with a hint per class.
 */
export interface Cause {
  category: string;
  hint: string;
}

const RULES: Array<{ test: RegExp; category: string; hint: string }> = [
  { test: /provider error (40[0-4]|413|422)\b/i, category: "model-refused", hint: "The model provider turned the request down for good (budget, key not allowed, model not found, input too large). Fix the agent's model or key; retrying will not help." },
  { test: /data plane: ref-unavailable/i, category: "context-unavailable", hint: "Part of the conversation was no longer available to the run (its text window had passed). Start a new thread." },
  { test: /^SHUTDOWN_DRAIN:/, category: "shutdown-drain", hint: "The pod running this was shut down mid-run (deploy or scale-down). Transient; the run is retried." },
  { test: /^run_interrupted/, category: "run-interrupted", hint: "The run was cut off while a tool was running. Look at which tool it was in a sample session." },
  { test: /^sandbox_unavailable\b/, category: "sandbox-unavailable", hint: "No sandbox could be started for the run. Platform-level: check sandbox capacity." },
  { test: /^lost:|agent run stopped responding|no heartbeat before timeout|stale on startup re-arm/i, category: "lost", hint: "No pod held the run and it never reported back. Platform-level: check the pod that picked it up." },
  // The orphan finalizer's old value stays as it is: analytics and the agent_runs metrics index exclude this exact text.
  { test: /^interrupted \(orphaned run\)$/, category: "interrupted (orphaned run)", hint: "The run was left running with no pod behind it and was cleaned up." },
  { test: /orphaned run/i, category: "orphaned", hint: "The run was left running with no pod behind it and was cleaned up." },
  { test: /could not be started|Failed to start|Dispatch did not complete|^retry dispatch /i, category: "not-started", hint: "The run never started. Check the dispatch logs for that session." },
  { test: /held by another user/i, category: "conversation-held", hint: "The conversation was held by another user, so the scheduled run could not start. Give the job its own conversation." },
  { test: /^session_locked\b|already processing/i, category: "session-lock", hint: "A second message arrived while a run held the conversation lock. Platform-level: queue or merge follow-ups instead of failing; per agent, look for automations or users posting repeatedly into one thread." },
  { test: /ended without emitting a result|silent early-return/i, category: "no-result", hint: "The run returned nothing — usually a lock or an early return. Check the session's claw logs; if it repeats, treat as a platform bug." },
  { test: /model stopped responding|stopped before completion/i, category: "model-stall", hint: "The model stalled after a tool call (often a slow or failed one). Shorten/limit the slow tool, or add a timeout and a retry instruction." },
  { test: /\btool\b.*\(\{.*not found|<\/arg_value>|arg_key/i, category: "tool-call-format", hint: "The model put the arguments inside the tool name (malformed tool-call output). Model/parser bug: switch this agent's model or fix the tool-call parser for it." },
  { test: /Tool [\w.-]+ not found/i, category: "unknown-tool", hint: "The model called a tool it does not have (stale prompt reference or hallucinated name). Remove the name from the prompt/skills or grant the tool." },
  { test: /Validation failed for tool|must have required propert|Invalid (content_query )?regex|invalid regular expression|is not a valid filter/i, category: "bad-arguments", hint: "Malformed tool arguments (missing required field, invalid regex or filter). Add a correct example call to the prompt or skill; make the tool description state the required fields." },
  { test: /No connection found for user/i, category: "missing-connection", hint: "The asking user has not connected this integration. Tell users to connect it, or enable an admin/global credential for the server." },
  { test: /forbids access via a personal access token|Bad credentials|authentication_error|token has been revoked|Not logged in|Authentication Failed|\b401\b/i, category: "credentials", hint: "The integration credential is invalid, revoked or the wrong kind (e.g. an org forbids classic PATs). Rotate it / use a fine-grained token or app." },
  { test: /Permission denied|\b403\b|forbidden/i, category: "permissions", hint: "The credential lacks access to that repo/resource. Grant access or stop the agent from querying it." },
  { test: /not found in .* on branch|Not found: listing|File '.*' not found|not a directory|ENOENT|Path not found|Wiki page not found/i, category: "wrong-path", hint: "The agent guessed a path, branch or page that does not exist. Make it list/search first (directory listing, search_code) and state the default branch and repo layout in its prompt or skill." },
  { test: /circuit breaker is open/i, category: "upstream-down", hint: "The upstream service's circuit breaker was open. Upstream reliability issue — fail fast and tell the user instead of retrying." },
  { test: /timeout|timed out|ReadTimeout|aborted due to timeout|ETIMEDOUT/i, category: "timeout", hint: "Upstream call timed out. Narrow the query (smaller time window, fewer fields), raise the tool timeout only if results are worth it, or fix the upstream." },
  { test: /rate limit|max_parallel|\b429\b|overloaded|server_is_overloaded/i, category: "rate-limit", hint: "Provider or API rate limit. Spread automations, cut parallel calls, or move the agent to a less loaded provider/key." },
  { test: /websocket closed|terminated|sse stream broken|connection error|fetch failed|socket hang up|upstream c/i, category: "connection", hint: "Transport dropped mid-call (provider or proxy). Usually transient; if frequent for one provider, move the agent or fix that path." },
  { test: /schema_validation_failed|Bad Request|beyond end of file/i, category: "bad-arguments", hint: "Malformed tool arguments or query rejected by the API. Add a correct example call to the prompt or skill; make the tool description state the accepted format." },
  { test: /Request failed with status code|Vespa search \d|HTTP \d{3}|status code \d{3}/i, category: "upstream-error", hint: "The upstream API returned an error status. Check whether it repeats for one repo/query (bad input) or across calls (upstream outage)." },
  { test: /"status":\s*"blocked"|\bblocked\b/i, category: "blocked-by-policy", hint: "The tool refused the action by policy. Expected for unsafe actions; if frequent, teach the agent which actions are allowed." },
  { test: /Maximum call stack size exceeded|is not a function|Cannot read properties of/i, category: "tool-crash", hint: "The tool itself crashed. Code bug in the tool — file it with the sample input." },
  { test: /(^|\s)No result\s*$/i, category: "empty-result", hint: "The tool returned nothing. Often a too-narrow query or wrong time window; check the arguments in a sample session." },
  { test: /^(I'll|I've|I will|I can|Here is|Here's|Verification passed|Done|#{1,3} )/, category: "output-recorded-as-error", hint: "The run's final answer was stored as its error and the run marked failed. Platform bug in result handling, not an agent problem." },
  { test: /cancelled by user/i, category: "user-cancel", hint: "Users stopped the run — often because it was slow or going the wrong way. Look at what the run was doing when cancelled." },
  { test: /run_timed_out|did not finish within/i, category: "run-timeout", hint: "The run hit the wall-clock limit. Reduce work per run (fewer tool calls, smaller scope) or split it." },
  { test: /empty_result|without producing|could not be generated/i, category: "empty-output", hint: "The run finished without the expected output. Check the prompt's output contract and the last turns of a failing session." },
];

const OTHER: Cause = { category: "other", hint: "Unclassified — read one failing session to find the cause." };
const CLASS_CAUSES = new Map<string, Cause>([[OTHER.category, OTHER]]);
for (const r of RULES) if (!CLASS_CAUSES.has(r.category)) CLASS_CAUSES.set(r.category, { category: r.category, hint: r.hint });

export const RUN_ERROR_CLASSES: readonly string[] = [...CLASS_CAUSES.keys()];

export function classify(text: string): Cause {
  // A stored class keeps its own hint.
  const own = CLASS_CAUSES.get(text);
  if (own) return own;
  for (const r of RULES) if (r.test.test(text)) return { category: r.category, hint: r.hint };
  return OTHER;
}

export const runErrorClass = (text: string): string => classify(text).category;

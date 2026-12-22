/**
 * LLM-as-judge for agent chain continuation decisions.
 * Uses structured JSON output to determine if a chain should continue or stop.
 */

import { LITELLM, litellmEndpoint } from "./config.js";
import { xor, xorEnabled, xorThreshold } from "./xor.js";

import { createLogger } from "./logger.js";
import { recordChatCompletion } from "./llm-usage.js";
import { internalFetch } from "./safe-fetch.js";
const log = createLogger("chain-judge");

const JEV_CONTINUE_THRESHOLD_ENV = "JEV_CHAIN_CONTINUE_THRESHOLD";

async function judgeViaJev(
  state: string,
  sourceAgent: string,
  targetAgent: string,
  judgeContext?: string,
): Promise<{ action: "continue" | "stop"; reason: string } | null> {
  if (!xorEnabled()) return null;
  const instructions = judgeContext
    ? [
        `An agent chain hands work from "${sourceAgent}" to "${targetAgent}".`,
        `The chain owner defined the rule for this hand-off. It is the ONLY criterion — apply it literally to the output and tool calls below, and do not substitute your own view of whether the work is complete or whether a human is involved:`,
        `"""${judgeContext}"""`,
        `Give the probability that "${targetAgent}" SHOULD be triggered next.`,
        `HIGH when the rule's CONTINUE condition is met. LOW when its STOP condition is met, when the rule is not clearly satisfied, or when the output is an error or empty.`,
      ].join("\n")
    : [
        `An agent chain hands work from "${sourceAgent}" to "${targetAgent}". Both are automated agents; there is no human between them.`,
        `Give the probability that "${targetAgent}" SHOULD be triggered next.`,
        `HIGH when the source produced actionable work the target must act on, the task is not yet complete, and the target can proceed with no human input.`,
        `LOW when the request is already complete, the output is an error or empty, or the agent is asking a human or waiting on human input — chains are agent-to-agent only.`,
      ].join("\n");
  const answers = await xor({ state, questions: { continue: { type: "noul", instructions } }, purpose: "chain-continuation" });
  const noul = answers?.["continue"]?.noul;
  if (typeof noul !== "number") return null;
  const threshold = xorThreshold(JEV_CONTINUE_THRESHOLD_ENV, 0.5);
  const action: "continue" | "stop" = noul >= threshold ? "continue" : "stop";
  log.info(`[chain-judge] ${sourceAgent} → ${targetAgent}: ${action} via jev (${noul.toFixed(2)} vs ${threshold})`);
  return { action, reason: `jev ${noul.toFixed(2)}≥${threshold}? ${action}` };
}

export interface ChainJudgeToolInvocation {
  toolName?: string;
  command?: string;
  isError?: boolean;
}

const JUDGE_RESULT_LIMIT = 8000;
const JUDGE_INVOCATION_LIMIT = 40;
const JUDGE_COMMAND_EXCERPT_LIMIT = 200;
const JUDGE_INVOCATION_BLOCK_LIMIT = 4000;

function summarizeInvocations(invocations: ChainJudgeToolInvocation[] | undefined): string {
  if (!invocations?.length) return "";
  const lines: string[] = [];
  for (const inv of invocations.slice(-JUDGE_INVOCATION_LIMIT)) {
    const name = typeof inv?.toolName === "string" ? inv.toolName : "";
    if (!name) continue;
    const rawCommand = typeof inv?.command === "string" ? inv.command.replace(/\s+/g, " ").trim() : "";
    const command =
      rawCommand.length > JUDGE_COMMAND_EXCERPT_LIMIT
        ? `${rawCommand.slice(0, JUDGE_COMMAND_EXCERPT_LIMIT)}…`
        : rawCommand;
    lines.push(`- ${name}${command ? `: ${command}` : ""}${inv?.isError ? " [error]" : ""}`);
  }
  let used = 0;
  const kept: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? "";
    if (used + line.length > JUDGE_INVOCATION_BLOCK_LIMIT) {
      kept.unshift("- … (earlier calls truncated)");
      break;
    }
    used += line.length;
    kept.unshift(line);
  }
  return kept.join("\n");
}

function windowResult(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.35);
  const tail = limit - head;
  return `${text.slice(0, head)}\n… [${text.length - limit} chars truncated] …\n${text.slice(-tail)}`;
}

export async function judgeChainContinuation(
  agentResult: string,
  sourceAgent: string,
  targetAgent: string,
  taskTemplate?: string,
  userQuery?: string,
  judgeContext?: string,
  toolInvocations?: ChainJudgeToolInvocation[],
): Promise<{ action: "continue" | "stop"; reason: string }> {
  try {
    const contextParts: string[] = [];
    if (userQuery) contextParts.push(`User's original request: "${userQuery}"`);
    if (taskTemplate) contextParts.push(`If continued, "${targetAgent}" will be asked: "${taskTemplate}"`);
    contextParts.push(`Agent "${sourceAgent}" just finished and produced the output below.`);
    contextParts.push(`You must decide: should "${targetAgent}" be triggered next?`);

    const invocationSummary = summarizeInvocations(toolInvocations);

    const userContent = [
      ...contextParts,
      ...(invocationSummary
        ? ["", `--- ${sourceAgent} Tool Calls ---`, invocationSummary]
        : []),
      "",
      `--- ${sourceAgent} Output ---`,
      windowResult(agentResult, JUDGE_RESULT_LIMIT),
    ].join("\n");

    const jevDecision = await judgeViaJev(userContent, sourceAgent, targetAgent, judgeContext);
    if (jevDecision) return jevDecision;

    const startedAt = Date.now();
    const res = await internalFetch(litellmEndpoint("/v1/chat/completions"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${LITELLM.apiKey}`,
      },
      body: JSON.stringify({
        model: LITELLM.model,
        messages: [
          {
            role: "system",
            content: `You control an agent chain. Two agents collaborate to fulfill the user's request.
${
  judgeContext
    ? `
OVERRIDING RULE FROM THE CHAIN OWNER — this OUTRANKS every default rule below. If it conflicts with the defaults, follow it and ignore the conflicting default. If its condition for continuing is not clearly met by the agent's output and tool calls, answer STOP.
"""
${judgeContext}
"""
`
    : ""
}

Your job: read the agent's output and decide CONTINUE or STOP, then call the \`decide\` tool with your decision.

STOP if:
- The agent completed the user's request — the answer/task is done
- The agent is asking the USER (human) a question or waiting for human input
- The agent cannot proceed without clarification from the user
- The output is an error or empty

CONTINUE if:
- The agent produced work that the next agent needs to act on (e.g. found issues to fix, created something to review)
- The agent explicitly handed off to the next agent with actionable items
- The task from the user's request is not yet fulfilled and the next agent can make progress WITHOUT human input

Key: if the agent needs a HUMAN to respond, STOP. Chains are agent-to-agent only.

You MUST call the \`decide\` tool — do not respond in plain text.`,
          },
          { role: "user", content: userContent },
        ],
        // Force a tool call. response_format: json_schema isn't reliably
        // enforced by Kimi via vLLM (reasoning prose leaks before JSON);
        // function calling with tool_choice IS, and it works across most
        // OpenAI-compatible models including Kimi.
        tools: [
          {
            type: "function",
            function: {
              name: "decide",
              description: "Decide whether the agent chain should continue or stop.",
              parameters: {
                type: "object",
                properties: {
                  action: { type: "string", enum: ["continue", "stop"], description: "continue triggers the target agent; stop ends the chain" },
                  reason: { type: "string", description: "Brief justification, max 80 characters. Be concise." },
                },
                required: ["action", "reason"],
                additionalProperties: false,
              },
            },
          },
        ],
        tool_choice: { type: "function", function: { name: "decide" } },
        // Kimi/vLLM occasionally writes verbose reasons even with the prompt
        // cap. 200 was too tight — saw real prod truncations like "...waiting
        // for hu" in JSON parse errors. 400 leaves headroom; tool args still
        // tend to be ~50-80 tokens in practice.
        max_tokens: 400,
        temperature: 0,
      }),
      // Kimi via vLLM is slow under load; 15s timed out repeatedly in prod.
      // 30s is still well under the upstream webhook timeout (60s).
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      log.warn(`[chain-judge] LLM returned ${res.status}, defaulting to stop`);
      return { action: "stop", reason: `LLM error ${res.status}` };
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string;
          tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
        };
      }>;
    };
    recordChatCompletion("judge", LITELLM.model, data, { startedAt });
    const message = data.choices?.[0]?.message;
    // Prefer the forced tool call. If for some reason the model still emitted
    // plain text (Kimi token-drop, vLLM serving glitch, etc.), fall back to
    // parsing message.content via the balanced-brace extractor.
    const toolArgs = message?.tool_calls?.[0]?.function?.arguments ?? "";
    const raw = toolArgs || (message?.content ?? "");

    // Brace extractor: handles the rare case where the model leaks reasoning
    // prose around the JSON (vLLM not enforcing tool_choice strictly, model
    // refusing the tool, etc.). Strict parse is tried first.
    const extractFirstJsonObject = (s: string): string | null => {
      let depth = 0;
      let start = -1;
      let inString = false;
      let escape = false;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (escape) { escape = false; continue; }
        if (ch === "\\") { escape = true; continue; }
        if (ch === '"') { inString = !inString; continue; }
        if (inString) continue;
        if (ch === "{") {
          if (depth === 0) start = i;
          depth++;
        } else if (ch === "}") {
          depth--;
          if (depth === 0 && start >= 0) return s.slice(start, i + 1);
        }
      }
      return null;
    };

    const tryParse = (text: string): { action: string; reason: string } | null => {
      try { return JSON.parse(text) as { action: string; reason: string }; }
      catch { return null; }
    };

    let decision = tryParse(raw);
    if (!decision) {
      const block = extractFirstJsonObject(raw);
      if (block) decision = tryParse(block);
    }

    if (decision) {
      log.info(`[chain-judge] ${sourceAgent} → ${targetAgent}: ${decision.action} (${decision.reason})`);
      // Fail closed: only an explicit "continue" triggers the target agent.
      // Anything malformed defaults to stop, matching every other failure
      // path here — the content fallback above can parse JSON echoed from
      // untrusted agent output, so a permissive default would let planted
      // text drive chain continuation.
      return {
        action: decision.action === "continue" ? "continue" : "stop",
        reason: typeof decision.reason === "string" ? decision.reason : "",
      };
    }
    log.warn(`[chain-judge] Failed to parse JSON: ${raw.slice(0, 200)}, defaulting to stop`);
    return { action: "stop", reason: "JSON parse error" };
  } catch (err) {
    log.warn(`[chain-judge] Failed, defaulting to stop:`, err instanceof Error ? err.message : err);
    return { action: "stop", reason: "fetch error" };
  }
}

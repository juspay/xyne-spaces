/**
 * Memory-write tool — lets the Digital Twin agent durably RECORD a new learning
 * about the user mid-conversation (not just read via memory-search). claw-auth says
 * whether this run retains the fact straight into their personal twin bank or keeps it
 * for them to approve. A retained fact is tagged like the
 * curator's output (user:<id> + subsystem:<label>) so recall + the respond/ignore
 * gate find it. Marked `origin:agent` so agent-authored memories are distinguishable from
 * curator-distilled ones.
 *
 * Twin-only: personal memory is per-user; this tool is registered only for the
 * digital-twin agent and also hard-gates on isDigitalTwinAgent at call time.
 */

import { Type } from "@sinclair/typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { bankIdForAgent, errorForLog, getMemoryProvider, isDigitalTwinAgent, isUserMemorySubsystem, USER_MEMORY_SUBSYSTEMS } from "xyne-claw-shared";
import { HINDSIGHT, SERVER } from "./config.js";

import { createLogger } from "./logger.js";
import { clawAuthHeaders } from "./run-credentials.js";
import { internalFetch } from "./safe-fetch.js";
const log = createLogger("memory-write");

const MAX_TEXT = 1500;

/** Whether this run's memory waits for the user's approval: claw-auth decides, and then keeps it. */
async function waitsForUser(memory: { agentSlug: string; userId: string; text: string; subsystem: string }): Promise<boolean> {
  const url = `${SERVER.authServiceUrl.replace(/\/+$/, "")}/claw/api/v1/internal/memory/twin-memory`;
  const res = await internalFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...clawAuthHeaders("POST", url) },
    body: JSON.stringify(memory),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`claw-auth answered ${res.status}`);
  const { data } = (await res.json()) as { data?: { waits?: unknown } };
  return data?.waits !== false;
}

export function buildMemoryWriteTool(
  agentSlug: string,
  userId: string,
  sessionId: string,
): ToolDefinition {
  return {
    name: "memory-write",
    label: "Save Agent Memory",
    description: [
      "Record a NEW durable fact about the user for their personal memory, so",
      "you (and the auto-reply gate) remember it in future conversations. It may",
      "wait for the user's approval first; the answer says which.",
      "",
      "Use SPARINGLY and only for a genuine, generalizable learning — e.g. a stable",
      "preference, a working relationship, an expertise area, or a respond/ignore",
      "pattern. Do NOT save one-off facts, transient state, or anything you're unsure",
      "of. If a similar fact may already exist, memory-search first and skip the write.",
      "",
      "Write `text` in the third person ('The user …'), one self-contained fact.",
      `Pick the single best subsystem: ${USER_MEMORY_SUBSYSTEMS.join(", ")}.`,
      "Use 'triage' for respond-vs-ignore behaviour (who/what they engage with vs ignore).",
    ].join("\n"),
    parameters: Type.Unsafe({
      type: "object",
      additionalProperties: false,
      properties: {
        text: {
          type: "string",
          description: "The fact to remember, third person and self-contained. e.g. 'The user ignores @channel broadcasts in #announcements but always replies to direct DMs from their manager.'",
        },
        subsystem: {
          type: "string",
          enum: [...USER_MEMORY_SUBSYSTEMS],
          description: "Which facet this fact belongs to. Use 'triage' for respond/ignore behaviour.",
        },
      },
      required: ["text", "subsystem"],
    }),
    async execute(_toolCallId: string, params: unknown) {
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], details: { error: true } });

      if (!HINDSIGHT.enabled) {
        log.warn(
          `[memory-write] HINDSIGHT disabled on this pod but agent has memoryEnabled — ` +
          `set HINDSIGHT_URL on xyne-claw and restart. agentSlug=${agentSlug} sessionId=${sessionId}`,
        );
        return fail("Memory not configured for this deployment.");
      }
      // Hard gate: only the twin agent writes personal memories.
      if (!isDigitalTwinAgent(agentSlug)) {
        return fail("memory-write is only available to the Digital Twin agent.");
      }

      const p = (params as Record<string, unknown> | undefined) ?? {};
      const text = typeof p["text"] === "string" ? p["text"].trim().slice(0, MAX_TEXT) : "";
      const subsystem = typeof p["subsystem"] === "string" ? p["subsystem"].trim() : "";
      if (!text) return fail("Error: text is required.");
      if (!isUserMemorySubsystem(subsystem)) {
        return fail(`Error: subsystem must be one of ${USER_MEMORY_SUBSYSTEMS.join(", ")}.`);
      }

      try {
        if (await waitsForUser({ agentSlug, userId, text, subsystem })) {
          log.info(`[memory-write] memory waits for approval userId=${userId} subsystem=${subsystem} sessionId=${sessionId}`);
          return {
            content: [{ type: "text" as const, text: "Not saved yet: this memory waits for the user's approval in their Digital Twin proposals. Don't write it again." }],
            details: { subsystem, waits: true },
          };
        }
        const provider = getMemoryProvider();
        const bankId = bankIdForAgent(agentSlug);
        const out = await provider.retain(bankId, [{
          content: text,
          // Same tag shape as the curator's approved memories (memory.ts /
          // digital-twin.ts) so recall + the gate treat it identically; +origin.
          tags: [`user:${userId}`, `subsystem:${subsystem}`, "scope:user", "origin:agent"],
          timestamp: new Date().toISOString(),
          // REQUIRED on the shared twin bank so observations never mix users.
          observationScopes: [[`user:${userId}`]],
        }]);
        const id = out?.[0]?.id;
        log.info(`[memory-write] retained agent memory userId=${userId} subsystem=${subsystem} id=${id ?? "?"} sessionId=${sessionId}`);
        return {
          content: [{ type: "text" as const, text: `Saved to ${subsystem} memory.` }],
          details: { subsystem, id: id ?? null },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn(`[memory-write] retain failed agent=${agentSlug} sessionId=${sessionId}: ${errorForLog(err)}`);
        return fail(`Failed to save memory: ${msg}`);
      }
    },
  };
}

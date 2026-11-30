/**
 * The memory bank a run's tools use. claw-auth sends a `memoryScope` (the
 * agent's org and id, and the run user's org) with every run and curator call,
 * and the runtime builds bank ids from it exactly as claw-auth does.
 */

import { memoryBankIdForScope, type MemoryScope } from "xyne-claw-shared";

/** A well-formed scope from an untrusted payload, or undefined. */
export function normalizeMemoryScope(raw: unknown): MemoryScope | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const orgId = str(r["orgId"]);
  const agentId = str(r["agentId"]);
  if (!orgId || !agentId) return undefined;
  const userOrgId = str(r["userOrgId"]);
  return { orgId, agentId, ...(userOrgId ? { userOrgId } : {}) };
}

/**
 * The bank for `agentSlug` in this run: the twin's is the run user's personal
 * bank, every other agent's its shared bank. Throws without a scope, since
 * there is then no bank to use.
 */
export function runMemoryBankId(scope: MemoryScope | undefined, agentSlug: string, userId: string): string {
  if (!scope) throw new Error("memoryScope is required for agent memory");
  return memoryBankIdForScope(scope, agentSlug, userId);
}

/**
 * Every write of an agent's config. The config carries a `revision`, new on each change: a page sends
 * the config back whole, so claw-auth sees which state the page edited. A change to one setting reads
 * the stored config again and goes on; a save of the whole config made on an older one is refused.
 */
import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@prisma/client";
import { configRevision } from "xyne-claw-shared/agent-config-texts";
import { withRevision } from "./agent-config-validation.js";
import { prisma, type AppTransactionClient } from "../db.js";
import { conflict, type HttpError } from "./http.js";

type Json = Record<string, unknown>;

const ATTEMPTS = 5;

export const configChanged = (): HttpError => conflict("These settings changed since you opened them. Reload the page and try again.", "text-changed");

/** Whether two configs hold the same settings, whatever their revisions. */
export const sameSettings = (a: Json, b: Json): boolean => isDeepStrictEqual({ ...a, revision: null }, { ...b, revision: null });

/** Refuse a save of the whole config that wasn't made on `stored`. */
export function assertRevision(sent: unknown, stored: unknown): void {
  if (configRevision(sent) !== configRevision(stored)) throw configChanged();
}

/**
 * Set agent `agentId`'s config to what `edit` makes of the stored one, with `data` beside it. The
 * write counts only while the row, its config included, is as it was read, and reads again otherwise. Null: no such agent.
 */
export async function editAgentConfig(agentId: string, edit: (stored: Json) => Json, data: Prisma.AgentUpdateManyMutationInput = {}, db: AppTransactionClient = prisma): Promise<Json | null> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const row = await db.agent.findUnique({ where: { id: agentId }, select: { config: true, updatedAt: true } });
    if (!row) return null;
    const stored = (row.config ?? {}) as Json;
    const next = withRevision(edit(stored));
    const { count } = await db.agent.updateMany({ where: { id: agentId, updatedAt: row.updatedAt, config: { equals: (row.config ?? Prisma.JsonNull) as Prisma.InputJsonValue } }, data: { ...data, config: next as Prisma.InputJsonValue } });
    if (count === 1) return next;
  }
  throw configChanged();
}

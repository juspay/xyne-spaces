import type { AgentAuditEvent } from "@prisma/client";
import { auditLogRepository } from "../repositories/index.js";
import { actingOrg } from "../acl/principal.js";

import { createLogger } from "../logger.js";
const log = createLogger("audit");

interface AuditLogEntry {
  /** The org it happened in; the acting person's when left out. A service names it. */
  orgId?: string;
  actorUserId?: string;
  eventType: AgentAuditEvent;
  targetId: string;
  description: string;
  metadata?: Record<string, unknown>;
}

/**
 * Write an entry to the AgentAuditLog table.
 * Never throws — errors are logged but not propagated to callers.
 */
export async function writeAuditLog(entry: AuditLogEntry): Promise<void> {
  try {
    const orgId = entry.orgId ?? actingOrg();
    if (!orgId) throw new Error(`no org for ${entry.eventType}`);
    await auditLogRepository.create({ ...entry, orgId });
  } catch (err) {
    log.error("[audit] Failed to write audit log:", err);
  }
}

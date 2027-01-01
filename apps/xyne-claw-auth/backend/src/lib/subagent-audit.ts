/** The audit rows of changes to a subagent, from its page (routes/subagents.ts) or a card (lib/agent-tools-apply.ts). */
import { writeAuditLog } from "./audit.js";

export type SubagentChange = "create" | "clone" | "update" | "disable" | "enable" | "share" | "unshare";

export interface SubagentChangeDetail {
  templateId?: string;
  /** Names of the changed fields. */
  changed?: string[];
  /** Who it was shared with or taken from. */
  userId?: string;
  role?: string;
  /** Approved from a card. */
  card?: true;
  /** The tools of a new subagent made from a card. */
  subagents?: string[];
  custom?: string[];
}

/** One audit row for a change to a subagent: ids and field names, never a text. */
export async function auditSubagent(row: { id: string; orgId: string | null }, actorUserId: string | undefined, action: SubagentChange, detail: SubagentChangeDetail = {}): Promise<void> {
  await writeAuditLog({
    ...(row.orgId ? { orgId: row.orgId } : {}),
    ...(actorUserId ? { actorUserId } : {}),
    eventType: action === "create" || action === "clone" ? "SUBAGENT_CREATED" : "SUBAGENT_UPDATED",
    targetId: row.id,
    description: `Subagent ${row.id}: ${[action, detail.changed?.join(", ") ?? detail.userId].filter(Boolean).join(" ")}`,
    metadata: { kind: "subagent", action, ...detail },
  });
}

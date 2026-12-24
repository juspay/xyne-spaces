/**
 * A scheduled job approved on its card: the clicking browser signs the whole approval (op
 * "delegate": agent, job, the SHA-256 of the task and context, workspace, end), and the data plane
 * checks and keeps it. Each fire must then match it (its plane/devices.rs `delegate`).
 */
import { sha256Hex } from "xyne-claw-shared/mcp/canonical-json";
import { DataPlaneError, deviceCall, storeText, type TextKind } from "./data-plane.js";

export const JOB_TEXTS = { task: "schedule-task", context: "schedule-context", label: "schedule-label" } as const satisfies Record<string, TextKind>;

/** The words on a job's card, as claw-auth signs them on it (card-signing.ts): its row holds only their markers. */
export const jobTextHash = (job: { task: string; context?: string | null | undefined }): Promise<string> =>
  sha256Hex(JSON.stringify([job.task, job.context || null]));

/** The words of a job the agent's own run set up, as stored texts of `job.userId`, who approved it; returns its columns. */
export async function takeOverTexts(job: { id: string; orgId: string; userId: string }, words: { task: string; context?: string; label?: string }): Promise<{ task: string; context: string | null; label: string | null }> {
  const actor = { orgId: job.orgId, userId: job.userId };
  const store = async (field: keyof typeof JOB_TEXTS) =>
    (await storeText(actor, JOB_TEXTS[field], { ...actor, jobId: job.id }, { plain: words[field]!, reason: "agent-schedule" })).marker;
  return { task: await store("task"), context: words.context ? await store("context") : null, label: words.label ? await store("label") : null };
}

export interface ApprovableJob {
  id: string;
  agentId: string;
  task: string;
  context: string | null;
  workspaceId: string | null;
}

/** Whether `signature` names this job, with the words its card shows. Read, not verified: a mismatch is refused here, where the person can be told. */
export async function namesJob(signature: string, job: ApprovableJob): Promise<boolean> {
  let signed: Record<string, unknown>;
  try {
    signed = JSON.parse(Buffer.from(signature.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return false;
  }
  const context = job.context?.trim();
  return !!job.workspaceId
    && signed["op"] === "delegate"
    && signed["agent"] === job.agentId
    && signed["job"] === job.id
    && signed["task"] === (await sha256Hex(job.task.trim()))
    && signed["context"] === (context ? await sha256Hex(context) : undefined)
    && signed["workspace"] === job.workspaceId;
}

/** Stores the approval at the data plane for `user`. Null when it is kept, else what to tell them. */
export async function keepJobApproval(user: { orgId: string; userId: string }, signature: string): Promise<string | null> {
  try {
    await deviceCall("delegate", user, { deviceSignature: signature });
    return null;
  } catch (err) {
    if (!(err instanceof DataPlaneError) || err.status >= 500) throw err;
    return err.status === 409
      ? "You've approved too many scheduled jobs. Remove an approval in Settings → Devices, then try again."
      : "This browser's approval wasn't accepted. Refresh the page and approve again.";
  }
}

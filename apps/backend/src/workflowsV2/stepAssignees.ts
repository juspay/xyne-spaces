/**
 * The approvers each "Wait for human" step of a workflow names, read from its saved definition.
 * Mirrors xyne-search's platform/db/workflowStepAssignee.ts (collectStepAssignees); storing them is
 * syncStepAssigneesTx (bypassAcl/transactions/adaptersPersistence.ts), and what they allow is the
 * authorizer's `approvalStep` and `execution` branches.
 *
 * Kept apart from permissions.ts, which the authorizer loads: this one imports the SDK.
 */
import { collectGateAssignees } from '@xyne/workflow-sdk';

/** Config step id → the emails its `assignee` names, lowercased and de-duplicated. Only steps that name someone. */
export type StepAssigneeMap = Map<string, string[]>;

/**
 * Every gate's approvers in a definition. `null` when the definition is not JSON: the caller then
 * leaves the stored approvers as they are, rather than wiping them on a definition it cannot read.
 */
export const collectStepAssignees = (config: string | null | undefined): StepAssigneeMap | null => {
  const found: StepAssigneeMap = new Map();
  if (!config) return found;

  let parsed: unknown;
  try {
    parsed = JSON.parse(config);
  } catch {
    return null;
  }

  for (const [stepId, value] of collectGateAssignees(parsed)) {
    const emails = toEmails(value);
    if (emails.length > 0) found.set(stepId, emails);
  }
  return found;
};

/** One email or a list of them; anything else names no one. */
const toEmails = (value: unknown): string[] => {
  const raw =
    typeof value === 'string'
      ? [value]
      : Array.isArray(value)
        ? value.filter((item): item is string => typeof item === 'string')
        : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const email of raw) {
    const key = email.trim().toLowerCase();
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
};

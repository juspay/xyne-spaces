/**
 * Which clicks on a Claw agent's card start an agent run (claw-auth routes/flow-action.ts). The
 * clicking browser signs each of these (packages/xyne-claw-shared/browser/device.ts
 * cardRunSignature: the card's message, the action and the hash of the values it sends), and
 * claw-auth starts none of them without that signature. Browser-safe: no imports.
 */

/**
 * Whether clicking `actionId` on a card whose `data.actionType` is `actionType` starts a run: a
 * write approved and continued, questions answered, a plan approved, a proposed agent run, a
 * /goal started, a brain build. Declines, dismissals and plain approvals run nothing.
 */
export function cardClickStartsRun(actionType: unknown, actionId: string): boolean {
  switch (actionType) {
    case "write":
      return actionId === "approve-continue" || actionId === "retry-continue";
    case "user-answer":
      return actionId !== "dismiss-user-question";
    case "plan-approval":
      return actionId !== "plan-reject";
    case "agent-call":
      return actionId === "agent-call-run";
    case "start-goal":
      return actionId === "start-goal";
    case "brain-build":
      return actionId === "brain-build-run";
    default:
      return false;
  }
}

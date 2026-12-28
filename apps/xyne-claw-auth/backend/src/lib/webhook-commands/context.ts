import type { Logger } from "../../logger.js";
import type { ResolvedAgent } from "../resolved-agent.js";
import type { ProviderOverride } from "../parseSlashCommand.js";
import type { SignedCommand } from "../data-plane.js";

export interface StopReconcileResult {
  stopped: number;
  cleaned: number;
  queued: number;
  hadRunningRows: boolean;
}

export interface WebhookCommandPayload {
  conversationId: string;
  channelId: string;
  userId: string;
}

export interface WebhookCommandCtx {
  agent: ResolvedAgent;
  payload: WebhookCommandPayload;
  log: Logger;
  userText: string;
  /** The command as the sender's device signed it, in Spaces (signed.ts). */
  signed?: SignedCommand;
  taskCommandText: string;
  immediateTaskCommand: boolean;
  autoGoalEnabled: boolean;
  isTwin: boolean;
  reply: (markdownText: string, failureLabel: string) => Promise<void>;
  /** Post a generated file (an HTML trace) in the thread the command was typed in. */
  attach: (file: { fileName: string; mimeType: string; content: string | Buffer; summary: string }) => Promise<void>;
  reconcileStoppedRuns: (
    conversationId: string,
    targetAgentSlug: string,
  ) => Promise<StopReconcileResult>;
}

/** The sender's device didn't approve the command: their browser may sign it again. */
export class CommandNotApproved extends Error {}
/** The message's command was carried out before (the event came twice, or its button was pressed twice). */
export class CommandUsed extends Error {}
/** The command couldn't be carried out just now; the thread was told. */
export class CommandFailed extends Error {}

/** The data plane's refusal of a command, by its reason. */
export function commandRefused(reason: string): Error {
  return reason === "command-used" ? new CommandUsed(reason) : new CommandNotApproved(reason);
}

export interface PendingGoalStart {
  condition: string;
  providerOverride?: ProviderOverride;
}

export type CommandOutcome =
  | { kind: "handled" }
  | {
      kind: "dispatch";
      task: string;
      compactBeforeRun: boolean;
      explicitQueueOnly: boolean;
      pendingGoalStart: PendingGoalStart | null;
      /** The command the run is for when the task doesn't start with it (autoGoal's /goal). */
      taskCommand?: string;
    };

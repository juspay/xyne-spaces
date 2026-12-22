export type AgentRunStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export type AgentRunTriggerSource = 'spaces' | 'scheduled' | 'chat' | 'api';

export interface ToolInvocation {
  readonly toolName: string;
  readonly args: unknown;
  readonly result: string;
  readonly isError: boolean;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly status?: 'running' | 'completed';
  readonly parentToolCallId?: string;
  readonly subagentName?: string;
  readonly toolCallId?: string;
}

import { isSealedText } from '../../../../../packages/xyne-claw-shared/browser/device';

/** Shown where the server left out run text (task, result, transcript): it is the person's own. */
export const RUN_TEXT_HIDDEN = 'Only visible to the person who ran it';

/** A run's task as shown: a task sealed for Claw's data plane is stored as a reference. */
export const runTaskText = <T extends string | null | undefined>(task: T): T | string =>
  isSealedText(task) ? 'Encrypted task' : task;

export interface AgentRun {
  readonly id: string;
  readonly sessionId: string;
  readonly userId: string;
  readonly agentSlug: string;
  readonly triggerSource: AgentRunTriggerSource;
  readonly status: AgentRunStatus;
  readonly currentToolLabel: string | null;
  /** Null (with `result`) for anyone but the run's own person: run text is theirs. */
  readonly task: string | null;
  readonly conversationId: string | null;
  readonly scheduledJobId: string | null;
  readonly channelId: string | null;
  readonly result: string | null;
  readonly error: string | null;
  readonly toolsUsed: string[];
  readonly toolInvocations: ToolInvocation[] | null;
  readonly tokensIn: number | null;
  readonly tokensOut: number | null;
  readonly tokensCacheRead: number | null;
  readonly tokensCacheWrite: number | null;
  readonly totalMs: number | null;
  readonly llmTotalMs: number | null;
  readonly llmDecodeMs: number | null;
  readonly llmWaitMs: number | null;
  readonly llmTurns: number | null;
  readonly llmRetries: number | null;
  readonly ttftMs: number | null;
  readonly tokensPerSec: number | null;
  readonly toolMs: number | null;
  readonly lastRetryReason: string | null;
  readonly rating: 'up' | 'down' | null;
  readonly ratingComment: string | null;
  readonly ratedAt: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly chatMessageId?: string | null;
  readonly userName?: string | null;
  readonly userEmail?: string | null;
  readonly provider?: string | null;
  readonly model?: string | null;
}

export type AgentRunSource =
  | 'automation'
  | 'scheduled'
  | 'people'
  | 'workflow'
  | 'delegated'
  | 'awakening';

export type AgentRunInflightState = 'live' | 'stuck' | 'lost';

export interface AgentRunInflight {
  readonly state: AgentRunInflightState;
  readonly idleMs: number;
  readonly owned: boolean;
}

export interface AgentRunMonitorDetail {
  readonly run: AgentRun;
  readonly source: AgentRunSource;
  readonly inflight: AgentRunInflight | null;
}

export interface AgentRunHealth {
  readonly sources: ReadonlyArray<{
    readonly id: string;
    readonly runs: number;
    readonly completed: number;
    readonly failed: number;
    readonly lost: number;
    readonly p50Ms: number | null;
  }>;
  readonly inflight: ReadonlyArray<{
    readonly sessionId: string;
    readonly state: AgentRunInflightState;
  }>;
  readonly reasons: ReadonlyArray<{ readonly error: string; readonly count: number }>;
}

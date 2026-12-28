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

import { hasAnyMarker } from '../../../../../packages/xyne-claw-shared/src/text-refs';

/** Shown where the server left out run text (task, result, transcript): it is the person's own. */
export const RUN_TEXT_HIDDEN = 'Only visible to the person who ran it';

/** A run's task as shown: one this browser couldn't open still holds its sealed text's marker. */
export const runTaskText = <T extends string | null | undefined>(task: T): T | string =>
  hasAnyMarker(task) ? 'Encrypted task' : task;

/* eslint-disable @typescript-eslint/naming-convention -- the keys are claw-auth's error class names */
/** A stored run error is one of these classes (claw-auth's run-error-class.ts), never raw text. */
const RUN_ERROR_LABELS: Record<string, string> = {
  'session-lock': 'The chat was busy with another run',
  'no-result': 'The run ended without a result',
  'model-stall': 'The model stopped responding',
  'tool-call-format': 'The model sent a malformed tool call',
  'unknown-tool': 'The agent called a tool it does not have',
  'bad-arguments': 'A tool was called with bad arguments',
  'missing-connection': 'A connection the run needs is missing',
  credentials: 'A connection’s credentials were rejected',
  permissions: 'Access was denied',
  'wrong-path': 'The agent looked for something that does not exist',
  'upstream-down': 'A service the run uses is down',
  timeout: 'A call timed out',
  'rate-limit': 'Rate limited by the provider',
  connection: 'The connection dropped',
  'upstream-error': 'A service returned an error',
  'blocked-by-policy': 'Blocked by policy',
  'tool-crash': 'A tool crashed',
  'empty-result': 'A tool returned nothing',
  'output-recorded-as-error': 'The answer was recorded as an error',
  'user-cancel': 'Cancelled by the user',
  'run-timeout': 'The run took too long',
  'empty-output': 'The run finished without the expected output',
  'model-refused': 'The model provider refused the request',
  'context-unavailable': 'Part of the chat could no longer be opened',
  'shutdown-drain': 'Interrupted by a deploy',
  'run-interrupted': 'Cut off while a tool was running',
  'sandbox-unavailable': 'No sandbox was available',
  lost: 'The run was lost',
  orphaned: 'The run was left without a worker',
  'not-started': 'The run never started',
  'conversation-held': 'The chat was held by another person',
  other: 'Failed for an unclassified reason',
};
/* eslint-enable @typescript-eslint/naming-convention */

/** A run's stored error class as a sentence; an older row's raw text as it is, unless it is sealed. */
export const runErrorLabel = (error: string): string =>
  RUN_ERROR_LABELS[error] ?? (hasAnyMarker(error) ? 'Encrypted error' : error);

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
  /** `errorDetail` and `retryDetail` are the sealed text behind the error classes, opened with the run. */
  readonly metadata?: { readonly errorDetail?: string; readonly retryDetail?: string } | null;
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

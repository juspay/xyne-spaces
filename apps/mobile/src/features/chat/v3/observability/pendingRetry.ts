import type { PromiseWithServerResult } from '@rocicorp/zero';
import { getCurrentSessionId } from '@xyne/shared/messages';
import { v4 as uuidv4 } from 'uuid';

import type {
  AppLogEventMap,
  CHAT_PENDING_RETRY_MUTATION_RESULT,
  CHAT_PENDING_RETRY_TAPPED,
  ChatPendingRetrySurface,
} from '@/src/observability/logging/events';

import type { OutboxEntry } from '../local/outbox/store';

type TappedFields = NonNullable<AppLogEventMap[typeof CHAT_PENDING_RETRY_TAPPED]>;
type ResultFields = NonNullable<AppLogEventMap[typeof CHAT_PENDING_RETRY_MUTATION_RESULT]>;
type RetryTrace = Omit<TappedFields, 'failureReason' | 'zeroStateAtSend' | 'zeroStateNow'>;

/** Where V3's retry telemetry goes: the events V2's `pendingRetryTelemetry` logs. */
export type RetryLog = {
  tapped: (fields: TappedFields) => void;
  result: (fields: ResultFields) => void;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const oneLine = (text: string, max: number): string =>
  text.replace(/[\r\n\t]+/g, ' ').slice(0, max);

const errorFields = (error: unknown): { errorType?: string; error?: string } => {
  if (typeof error === 'string') return { error: oneLine(error, 240) };
  if (error instanceof Error) {
    return { errorType: error.name.slice(0, 80), error: oneLine(error.message, 240) };
  }
  if (!isRecord(error)) return {};
  const type = typeof error['type'] === 'string' ? error['type'] : undefined;
  const message = typeof error['message'] === 'string' ? error['message'] : undefined;
  return {
    ...(type ? { errorType: type.slice(0, 80) } : {}),
    ...(message ? { error: oneLine(message, 240) } : {}),
  };
};

const failureReasonOf = (entry: OutboxEntry): TappedFields['failureReason'] => {
  if (entry.sessionId !== getCurrentSessionId()) return 'previous_session';
  if (entry.state === 'failed') return 'mutator_app_error';
  return entry.state === 'queued' ? 'zero_state_at_send_failed' : 'unknown';
};

/**
 * V2's `CHAT_PENDING_RETRY_*` events for a retry of a V3 outbox message: one when the retry is
 * tapped, then the dispatch and Zero's client and server answers. Never throws or delays a send.
 */
export const createPendingRetryReporter = (log: RetryLog) => {
  const traces = new Map<string, RetryTrace>();

  const result = (
    trace: RetryTrace,
    phase: ResultFields['phase'],
    outcome: ResultFields['outcome'],
    startedAt: number,
    error?: unknown,
  ): void => {
    try {
      log.result({
        ...trace,
        phase,
        outcome,
        durationMs: Date.now() - startedAt,
        zeroMutateCalled: true,
        ...(outcome === 'error' ? errorFields(error) : {}),
      });
    } catch {
      // Telemetry must never block the send lifecycle.
    }
  };

  const observe = (
    trace: RetryTrace,
    phase: 'client' | 'server',
    promise: Promise<unknown>,
    startedAt: number,
  ): void => {
    void promise.then(
      answer => {
        if (isRecord(answer) && answer['type'] === 'error') {
          result(trace, phase, 'error', startedAt, answer['error']);
        } else {
          result(
            trace,
            phase,
            isRecord(answer) && answer['type'] === 'success' ? 'success' : 'unknown',
            startedAt,
          );
        }
      },
      error => result(trace, phase, 'error', startedAt, error),
    );
  };

  return {
    /** The user tapped retry on `entry`. The next send of that message reports its answers. */
    tapped(entry: OutboxEntry, surface: ChatPendingRetrySurface, zeroStateNow: string): void {
      try {
        const trace: RetryTrace = {
          retryAttemptId: uuidv4(),
          surface,
          messageId: entry.messageId,
          conversationId: entry.conversationId,
          channelId: entry.channelId,
          sendKind: entry.kind,
          mutation: entry.kind === 'channel' ? 'conversations.send' : 'messages.send',
        };
        traces.set(entry.messageId, trace);
        log.tapped({
          ...trace,
          failureReason: failureReasonOf(entry),
          zeroStateAtSend: entry.zeroStateAtSend,
          zeroStateNow,
        });
      } catch {
        // Telemetry must never block a retry.
      }
    },

    /** Runs the send; a retry's send also reports how Zero answered it. */
    dispatch(messageId: string, send: () => PromiseWithServerResult): PromiseWithServerResult {
      const trace = traces.get(messageId);
      if (!trace) return send();
      traces.delete(messageId);
      const startedAt = Date.now();
      let mutation: PromiseWithServerResult;
      try {
        mutation = send();
      } catch (error) {
        result(trace, 'dispatch', 'error', startedAt, error);
        throw error;
      }
      result(trace, 'dispatch', 'started', startedAt);
      observe(trace, 'client', mutation.client, startedAt);
      observe(trace, 'server', mutation.server, startedAt);
      return mutation;
    },
  };
};

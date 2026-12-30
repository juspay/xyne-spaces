import type { UnreadableString } from '@xyne/spec';
import { savedTextOf } from '@/workflowsV2/encryption/workflowTransit';

/** A finished run's result as a callback route gets it (spec `clawRunResult`): its texts encrypted for the run's workspace. */
export type ClawRunResult = {
  status?: string;
  result?: UnreadableString;
  resultJson?: Record<string, unknown>;
  error?: UnreadableString;
  filesNotSent?: number;
};

/** The result as a run's saved data holds it. */
export function savedClawResult({ status, result, resultJson, error, filesNotSent }: ClawRunResult): Record<string, unknown> {
  // Only a finished run has an answer.
  const answered = status === undefined || status === 'completed';
  return {
    ...(status !== undefined ? { status } : {}),
    ...(!answered ? {} : resultJson ? { result: resultJson } : result ? { result: savedTextOf(result) } : {}),
    ...(error ? { error: savedTextOf(error) } : {}),
    ...(filesNotSent ? { filesNotSent } : {}),
  };
}

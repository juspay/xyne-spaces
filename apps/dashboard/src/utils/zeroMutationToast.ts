import { toast } from 'sonner';
import { parseDependencyGateErrorMessage } from '@xyne/shared';

/**
 * The shape `zero.mutate(...)` returns. Zero applies the mutation optimistically
 * and RESOLVES `.server` with the authoritative result — it does NOT reject for
 * application errors, which arrive as `{ type: 'error', error: { message } }`.
 */
type ZeroMutationResult = {
  server: Promise<{ type?: string; error?: { message?: string } } | undefined>;
};

/**
 * Awaits a Zero mutator's server result and surfaces the REAL error as a toast.
 *
 * A bare `void zero.mutate(...)` drops the server result, so a server-side
 * rejection (permission, board constraint, terminal-status guard, "not
 * found"…) silently rolls back the optimistic write and the user sees nothing.
 * Routing the mutation through this helper turns that silent rollback into the
 * actual server message instead of a generic/absent one.
 *
 * Returns `true` when the mutation succeeded and `false` otherwise, so callers
 * that need a success side effect (success toast, navigation) can gate on it.
 */
export async function settleMutation(mutation: ZeroMutationResult): Promise<boolean> {
  try {
    const result = await mutation.server;
    return result?.type !== 'error';
  } catch {
    return false;
  }
}

/**
 * Turns a dependency gate refusal into a sentence a person can act on. Stage moves from the
 * board, the ticket and the list ask before moving; this covers the surfaces that do not, and
 * races where a blocker changed between the question and the move.
 */
export function friendlyMutationMessage(message: string | undefined): string | undefined {
  const gate = parseDependencyGateErrorMessage(message);
  if (!gate) return message;
  const waiting = `${gate.count} unfinished ${gate.count === 1 ? 'dependency' : 'dependencies'}`;
  return gate.code === 'DEPENDENCY_GATE_HARD'
    ? `This ticket can't move there yet: it is waiting on ${waiting}, and only a workspace admin can override a hard dependency.`
    : `This ticket is waiting on ${waiting}. Open the ticket and move it from there to give a reason.`;
}

export async function surfaceMutationError(
  mutation: ZeroMutationResult,
  fallback = 'Something went wrong. Please try again.',
): Promise<boolean> {
  try {
    const result = await mutation.server;
    if (result?.type === 'error') {
      toast.error(friendlyMutationMessage(result.error?.message) || fallback);
      return false;
    }
    return true;
  } catch (err) {
    toast.error(err instanceof Error ? err.message : fallback);
    return false;
  }
}

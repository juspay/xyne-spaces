export type DeferredTask = { cancel: () => void };

/**
 * Runs `task` on the next macrotask, after the current JS work and its React commit.
 *
 * Replaces `InteractionManager.runAfterInteractions`, which React Native 0.88 removed. Since
 * 0.80 it no longer waited for interactions: it was a `setImmediate` stub, so this keeps the
 * exact timing every caller already had.
 */
export function deferToNextTask(task: () => void): DeferredTask {
  const id = setImmediate(task);
  return { cancel: () => clearImmediate(id) };
}

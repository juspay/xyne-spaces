/**
 * What stands in for the locked turn at `index`: one card at the chat's first locked turn, a short
 * line where a later run of them starts, nothing for the rest. Null for a turn that is readable.
 */
export function lockedTurnView(
  messages: readonly { locked?: boolean }[],
  index: number,
): 'card' | 'line' | 'hidden' | null {
  if (!messages[index]?.locked) return null;
  if (messages[index - 1]?.locked) return 'hidden';
  return messages.findIndex(m => m.locked) === index ? 'card' : 'line';
}

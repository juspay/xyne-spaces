/**
 * Whether what POST /texts/intake named is the text this page asked for: its kind, and a slot with
 * every row id the page knows (a target given by slug or session names a row only the server has).
 */
export function namesTarget(intake: { kind: string; slot: string }, kind: string, target: Record<string, unknown>): boolean {
  const parts = intake.slot.split("/");
  const { memoryFile } = target as { memoryFile?: { agentSlug: string; name: string } };
  const known = [target["loopCommandId"], target["scheduledJobId"], target["projectId"], target["requestId"], target["agentSlugForInstructions"], memoryFile?.agentSlug, memoryFile?.name];
  return intake.kind === kind && known.every((id) => id === undefined || parts.includes(String(id)));
}

/**
 * A workflow form as the browser sends it: the run form (trigger `input`), a saved draft's `data`,
 * a wait step's form (resume `data.data`) and a conversation turn's `values` / `context`. Their
 * fields are the workflow's own, known only at runtime, so no plaintext list can name them: the
 * browser seals each whole (the contract's unreadableJson()), and the encryption service stores it
 * tagged as a workflow form. Before the package sees it, it is split
 * (`/internal/encryption/server/split-workflow-form`): the form comes back with each string
 * stored ciphertext on its own, its keys, numbers and booleans as they are, which is how a run's
 * other values are held, so the package walks it as before. Only the encryption service opens it.
 */
import { type UnreadableString, openForEncryptionService } from '@xyne/spec';
import { getEncryptionProvider } from '@/services/encryption/provider';
import { isStorageCiphertext } from './workflowTransit';

/**
 * The form `value` holds, as the package takes it. With client encryption off, the box holds the
 * JSON the contract checked as sent, and it is that JSON.
 */
export async function workflowForm(
  value: UnreadableString,
  workspaceId: string
): Promise<Record<string, unknown>> {
  const received = openForEncryptionService(value);
  if (isStorageCiphertext(received))
    return getEncryptionProvider().splitWorkflowForm({ entityId: workspaceId, value: received });
  return JSON.parse(received) as Record<string, unknown>;
}

/** A run's form as its caller sent it, without `chat`: only /workflow says which thread a run belongs to. */
export async function runForm(value: UnreadableString, workspaceId: string): Promise<Record<string, unknown>> {
  const { chat, ...form } = await workflowForm(value, workspaceId);
  const isThread = typeof chat === 'object' && chat !== null && 'conversationId' in chat;
  return chat === undefined || isThread ? form : { ...form, chat };
}

/**
 * A text field the browser encrypted (a wait step's feedback, a conversation's typed answer, a
 * credential's secret), as the package stores it: its storage ciphertext, as a run's other text is
 * held (the text as sent with client encryption off, which the save encrypts). Nothing is opened.
 */
export function workflowText(value: UnreadableString): string {
  return openForEncryptionService(value);
}

/** A conversation turn as the contract hands it over (a bot's or the browser's): its text, values and context still sealed. */
type SealedTurn = {
  text?: UnreadableString | null;
  values?: UnreadableString | null;
  context?: UnreadableString | null;
};
/** The same turn as the package takes it. */
type TakenTurn<T extends SealedTurn> = Omit<T, 'text' | 'values' | 'context'> & {
  text?: string | null;
  values?: Record<string, unknown> | null;
  context?: Record<string, unknown> | null;
};

/** A conversation turn as the package takes it: the typed answer as stored text, the form's values and the context split. */
export async function conversationTurn<T extends SealedTurn>(
  turn: T,
  workspaceId: string
): Promise<TakenTurn<T>> {
  const { text, values, context, ...rest } = turn;
  return {
    ...rest,
    ...(text == null ? { text } : { text: workflowText(text) }),
    ...(values == null ? { values } : { values: await workflowForm(values, workspaceId) }),
    ...(context == null ? { context } : { context: await workflowForm(context, workspaceId) }),
  };
}

/** A resume's decision as the contract hands it over: its feedback and the step's form still sealed. */
type SealedDecision = { feedback?: UnreadableString; data?: UnreadableString };
/** The same decision as the package takes it. */
type TakenDecision<T extends SealedDecision> = Omit<T, 'feedback' | 'data'> & {
  feedback?: string;
  data?: Record<string, unknown>;
};

/** A resume's decision as the package takes it: the feedback as stored text, the step's form split. */
export async function resumeDecision<T extends SealedDecision>(
  decision: T,
  workspaceId: string
): Promise<TakenDecision<T>> {
  const { feedback, data, ...rest } = decision;
  return {
    ...rest,
    ...(feedback === undefined ? {} : { feedback: workflowText(feedback) }),
    ...(data === undefined ? {} : { data: await workflowForm(data, workspaceId) }),
  };
}

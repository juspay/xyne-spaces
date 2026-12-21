/**
 * How an Ask AI turn's typed task is sent: sealed in this browser for Claw's data plane, or in
 * plain as before. Pure decisions and one small cache, shared by the stream worker and the stream
 * manager. Statically importable only (the worker bundle takes no dynamic imports).
 */
import type { TaskIntake } from '../../../../../packages/xyne-claw-shared/browser/device';

/** The cmd+K answer agent: the Spaces backend searches with its query, so it also goes in plain. */
export const CMDK_ANSWER_AGENT_SLUG = 'cmdk-answer';

/** How long a task-intake reply is used before it is asked for again. */
export const TASK_INTAKE_TTL_MS = 60_000;

/** The most base64url text of a sealed task a request carries; a longer task goes in plain. */
export const MAX_SEALED_TASK_CHARS = 256 * 1024;

/** Why a sealed turn did not start, as the failed frame's `errorCode` names it. */
export type SealFailureCode = 'intake-key-changed' | 'plain-task-required' | 'task-seal-refused';

const SEAL_FAILURE_CODES: readonly SealFailureCode[] = [
  'intake-key-changed',
  'plain-task-required',
  'task-seal-refused',
];

/** The parts of a turn that decide whether its task may be sealed. */
export interface SealableTurn {
  query: string;
  sandboxMode?: 'remote' | 'local' | 'container' | undefined;
  modelProvider?: 'litellm' | 'spaces' | 'local-harness' | undefined;
  attachedContext?: ReadonlyArray<{ type: string }> | undefined;
}

/**
 * Whether this turn's task may be sealed: it has text, and it does not run on the user's own
 * machine (a local or container sandbox, a local model harness, a local folder attached), where
 * the task is needed in plain.
 */
export function canSealTurn(turn: SealableTurn): boolean {
  if (!turn.query.trim()) return false;
  if (turn.sandboxMode === 'local' || turn.sandboxMode === 'container') return false;
  if (turn.modelProvider === 'local-harness') return false;
  return !turn.attachedContext?.some(item => item.type === 'local-folder');
}

/** The seal failure a stream frame reports, when it is a failed turn that names one. */
export function sealFailureCode(frame: Record<string, unknown>): SealFailureCode | undefined {
  const type = frame['type'];
  if (type !== 'error' && type !== 'complete' && type !== 'done') return undefined;
  return SEAL_FAILURE_CODES.find(code => code === frame['errorCode']);
}

/** The fields of a request that say which turn it is. */
export interface TurnPlacement {
  parentMessageId?: string;
  isRegenerate?: boolean;
  isEditUserMessage?: boolean;
  editedUserMessageId?: string;
  parentAssistantMessageId?: string;
}

/**
 * `body` sent again after its first try did not start: as a regenerate of the user message that
 * try made (`userMessageId`), so no second user message is made. Without that id it goes as it
 * first went.
 */
export function resendAsRegenerate<T extends TurnPlacement>(
  body: T,
  userMessageId: string | undefined,
): T {
  if (!userMessageId) return body;
  const {
    isEditUserMessage: _edit,
    editedUserMessageId: _edited,
    parentAssistantMessageId: _parentAssistant,
    ...rest
  } = body;
  return { ...rest, parentMessageId: userMessageId, isRegenerate: true } as T;
}

/** The fields of a new turn that decide whether it asks for a chat title. */
export interface TitleTurn {
  conversationId: string;
  agentSlug?: string | undefined;
  isRegenerate?: boolean | undefined;
  isEditUserMessage?: boolean | undefined;
  draftMode?: boolean | undefined;
  localUserMessageId?: string | undefined;
}

/**
 * Whether a turn asks for a chat title: the conversation's first turn (no conversation yet, or
 * nothing in it before this turn), and not a regenerate, an edit, a draft or a cmd+K answer.
 * `messages` is the thread as it starts streaming: what came before, this turn's user message
 * and its streaming reply.
 */
export function asksForTitle(
  turn: TitleTurn,
  messages: ReadonlyArray<{ id: string; type: string; isStreaming?: boolean | undefined }>,
): boolean {
  if (turn.isRegenerate || turn.isEditUserMessage || turn.draftMode) return false;
  if (turn.agentSlug === CMDK_ANSWER_AGENT_SLUG) return false;
  if (!turn.conversationId.trim()) return true;
  return !messages.some(
    m => m.id !== turn.localUserMessageId && !(m.type === 'bot' && m.isStreaming === true),
  );
}

/**
 * Claw's task-intake replies by agent slug, each used for `TASK_INTAKE_TTL_MS`. A slug whose
 * fetch did not answer is remembered as none for the same time, so its turns go in plain without
 * asking on every send.
 */
export class TaskIntakeCache {
  private readonly entries = new Map<string, { at: number; intake: Promise<TaskIntake | null> }>();
  private readonly fetchIntake: (slug: string) => Promise<TaskIntake | null>;
  private readonly now: () => number;

  constructor(
    fetchIntake: (slug: string) => Promise<TaskIntake | null>,
    now: () => number = Date.now,
  ) {
    this.fetchIntake = fetchIntake;
    this.now = now;
  }

  /** The intake for `slug`; none when Claw did not give one. */
  get(slug: string): Promise<TaskIntake | null> {
    const kept = this.entries.get(slug);
    if (kept && this.now() - kept.at < TASK_INTAKE_TTL_MS) return kept.intake;
    const intake = this.fetchIntake(slug).catch(() => null);
    this.entries.set(slug, { at: this.now(), intake });
    return intake;
  }

  /** Forget what is kept for `slug`: the next `get` asks again. */
  drop(slug: string): void {
    this.entries.delete(slug);
  }
}

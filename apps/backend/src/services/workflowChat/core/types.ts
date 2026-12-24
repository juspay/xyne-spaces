import type { PauseFormField, PauseState } from '@xyne/workflow-sdk';
import { z } from 'zod';

/** The thread a run talks in: the run's `chat` trigger input. */
export const chatInputSchema = z.object({
  platform: z.string(),
  installedAppId: z.string(),
  channelId: z.string(),
  conversationId: z.string(),
});
export type ChatInput = z.infer<typeof chatInputSchema>;
export type ChatThread = ChatInput & { workspaceId: string };

export interface ChatWorkflow {
  id: string;
  name: string;
  summary: string | null;
  fields: PauseFormField[];
}

/** One filled field of a form, as it is shown back: a select's label, Yes or No for a checkbox. */
export interface FormAnswer {
  label: string;
  value: string;
}

export interface ChatGate {
  executionId: string;
  nodePath: string;
  pause: PauseState;
  runUrl: string;
}

export interface ChatAnswer {
  /** The outcome and who gave it: "Request changes · by Asha". */
  status: string;
  /** What was sent, field by field. */
  fields: FormAnswer[];
}

export interface ChatFailedRun {
  executionId: string;
  runUrl: string;
  reason?: string;
  /** The step the run stopped at, which a re-run starts from. */
  failedStep?: string;
}

/** A chat platform workflows can talk in. Add one by implementing this and listing it in runtime.ts. */
export interface ChatAdapter {
  readonly platform: string;
  /** Post the person's message that opens the thread. */
  openThread(
    place: { installedAppId: string; channelId: string },
    userId: string,
    markdown: string
  ): Promise<ChatInput>;
  /** Post as the person when `userId` is given, else as the app's bot. */
  postMessage(thread: ChatThread, markdown: string, userId?: string): Promise<void>;
  postGate(thread: ChatThread, gate: ChatGate): Promise<void>;
  /** Show the gate's card as answered: the answer in place of the form and buttons. */
  closeGate(thread: ChatThread, gate: ChatGate, answer: ChatAnswer): Promise<void>;
  /** Say the run failed, with a way to run it again from the failed step. */
  postFailure(thread: ChatThread, run: ChatFailedRun): Promise<void>;
}

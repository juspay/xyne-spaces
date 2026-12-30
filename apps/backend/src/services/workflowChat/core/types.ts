import type { PauseFormField } from '@xyne/workflow-sdk';
import { entityLinkOwnerSchema } from '@xyne/shared';
import { z } from 'zod';
import { getFrontendUrl, isTrustedOriginalHostname } from '@/utils/publicUrls';

function isOurFrontend(url: string): boolean {
  if (url === getFrontendUrl()) return true;
  if (!URL.canParse(url)) return false;
  const { origin, hostname } = new URL(url);
  return url === origin && isTrustedOriginalHostname(hostname);
}

export const chatInputSchema = z.object({
  channelId: z.string(),
  conversationId: z.string(),
  frontendUrl: z.string().refine(isOurFrontend).catch(() => getFrontendUrl()),
});
export type ChatInput = z.infer<typeof chatInputSchema>;
export type ChatThread = ChatInput & { workspaceId: string };

export const commandPlaceSchema = chatInputSchema
  .omit({ frontendUrl: true })
  .partial({ conversationId: true })
  .extend({
    discussionOwner: entityLinkOwnerSchema.optional(),
    draftFileIds: z.array(z.string()).default([]),
  });
export type CommandPlace = z.infer<typeof commandPlaceSchema>;
export type ChatPlace = Omit<CommandPlace, 'draftFileIds'> & Pick<ChatInput, 'frontendUrl'>;

export interface ChatWorkflow {
  id: string;
  name: string;
  summary: string | null;
  inputSchema: Record<string, unknown>;
  fields: PauseFormField[];
}

export interface FormAnswer {
  label: string;
  value: string;
}

export interface ChatMessage {
  title?: string;
  fields: FormAnswer[];
}

export interface ChatFailedRun {
  executionId: string;
  runUrl: string;
  reason?: string;
  failedStep?: string;
}

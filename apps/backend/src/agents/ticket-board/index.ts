/**
 * Ticket board suggestion agent.
 *
 * The backend only needs the chosen board's id, one of the candidates it sent. Through the egress
 * gateway the model's reply is never opened here: the encryption service reads that id out of it
 * (chatCompletionFacts, the `ticketBoard` answer, fact `chosenId`). The name comes from the candidate.
 */
import { extractPlainTextFromHtml } from '@/utils/contentUtils';
import { AgentsConfig } from '../config.js';
import { logLLMCallStart, logLLMError } from '../agentLogger.js';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
import { chatCompletionFacts } from '@/services/llm/llmTransport';
import { shapedText } from '@/services/llm/unreadablePrompt';
import { unreadableText, type UnreadableText } from '@/services/encryption/egress';
import { OrgLLMServiceAccountPurpose } from '@xyne/shared';
import type { UnreadableString } from '@xyne/spec';
import { stripDlpTokens } from '@xyne/transform/utils/dlpTokens';

const MAX_TITLE_LENGTH = 500;
const MAX_DESCRIPTION_LENGTH = 4000;
const MAX_BOARD_DESCRIPTION_LENGTH = 1000;
const AGENT_NAME = 'TicketBoard';

// ============================================================================
// Types
// ============================================================================

export interface TicketBoardContext {
  readonly userId: string;
  readonly projectId: string;
  /** The project's workspace: the model's reply is read under its keys. */
  readonly workspaceId: string;
}

export interface TicketBoardCandidateInput {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly boardType?: string;
  readonly stageCount?: number;
}

export interface TicketBoardInput {
  readonly title: UnreadableString;
  readonly description?: UnreadableString;
  readonly candidates: readonly TicketBoardCandidateInput[];
}

export interface TicketBoardOutput {
  readonly suggestedBoardId: string | null;
  readonly suggestedBoardName: string | null;
}

// ============================================================================
// Prompt
// ============================================================================

export const BOARD_TASK_INSTRUCTION =
  'You are a support triage assistant. Analyze the new ticket and suggest the most suitable board from the available candidates.';

const SYSTEM_INSTRUCTIONS = `${BOARD_TASK_INSTRUCTION}

Return ONLY valid JSON with this exact schema:
{
  "id": string | null
}

Rules:
- "id" is the chosen board's id, exactly as given in the candidate list.
- If no suitable board is found, return null for "id".
- Output JSON only, no extra text.
- Do not include reasoning, analysis, or thinking tags.`;

const truncateText = (value: string, maxLength: number): string => {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength)}...`;
};

const normalizePromptText = (value: string, maxLength: number): string =>
  // DLP tokens become placeholders before the cut: a cut can split a token.
  truncateText(extractPlainTextFromHtml(stripDlpTokens(value)), maxLength);

const formatCandidateList = (candidates: readonly TicketBoardCandidateInput[]): string =>
  candidates
    .map((candidate, index) => {
      const description = candidate.description
        ? normalizePromptText(candidate.description, MAX_BOARD_DESCRIPTION_LENGTH)
        : '';
      return [
        `<candidate index="${index + 1}">`,
        ` <id>${candidate.id}</id>`,
        ` <name>${candidate.name}</name>`,
        candidate.description ? ` <description>${description}</description>` : undefined,
        candidate.boardType ? ` <boardType>${candidate.boardType}</boardType>` : undefined,
        candidate.stageCount ? ` <stageCount>${candidate.stageCount}</stageCount>` : undefined,
        `</candidate>`,
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n');

/** The prompt: the title and description as UnreadableStrings, HTML to text and cut in a compose. */
export const buildPrompt = async (input: TicketBoardInput, workspaceId: string): Promise<UnreadableText> => {
  const formattedTitle = await shapedText(input.title, { workspaceId, steps: ['stripHtml'], maxLength: MAX_TITLE_LENGTH });
  const formattedDescription = input.description
    ? await shapedText(input.description, { workspaceId, steps: ['stripHtml'], maxLength: MAX_DESCRIPTION_LENGTH })
    : '';
  const candidateList = formatCandidateList(input.candidates);

  return unreadableText`Analyze the new ticket provided below and suggest the most suitable board from the available candidates.

<new_ticket>
 <title>${formattedTitle}</title>
 <description>${formattedDescription}</description>
</new_ticket>

<available_boards>
${candidateList}
</available_boards>`;
};

// ============================================================================
// Execution Function
// ============================================================================

export async function analyzeTicketBoard(
  input: TicketBoardInput,
  context: TicketBoardContext,
  agentsConfig?: AgentsConfig,
): Promise<TicketBoardOutput> {
  if (!input.candidates || input.candidates.length === 0) {
    return { suggestedBoardId: null, suggestedBoardName: null };
  }

  const cacConfig = agentsConfig ?? (await AgentsConfig.fetch());
  const modelName = cacConfig.ticketBoardModelName;
  const credential =
    (await orgLLMCredentialService.getCredentialByProjectId(context.projectId, OrgLLMServiceAccountPurpose.DEFAULT)) ??
    (await orgLLMCredentialService.getCredentialByUserId(context.userId, OrgLLMServiceAccountPurpose.DEFAULT));
  if (!credential) {
    throw new Error('LiteLLM credentials are not configured for this organization');
  }

  logLLMCallStart(AGENT_NAME, modelName, 'ORG_LITELLM_SERVICE_ACCOUNT');
  try {
    const { facts } = await chatCompletionFacts(
      {
        credential,
        model: modelName,
        messages: [
          { role: 'system', content: SYSTEM_INSTRUCTIONS },
          { role: 'user', content: await buildPrompt(input, context.workspaceId) },
        ],
        workspaceId: context.workspaceId,
        options: { temperature: 0.2, chat_template_kwargs: { enable_thinking: false } },
        operation: 'ticket-board',
      },
      'ticketBoard',
    );
    // Only an id the backend sent counts; the name is the candidate's own.
    const chosen = input.candidates.find((candidate) => candidate.id === facts.chosenId);
    return { suggestedBoardId: chosen?.id ?? null, suggestedBoardName: chosen?.name ?? null };
  } catch (error) {
    logLLMError(AGENT_NAME, error);
    throw error;
  }
}

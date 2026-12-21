/**
 * Email Quick Rewrite Agent
 *
 * Takes the whole prompt the dashboard builds and returns the model's rewrite. The backend never
 * reads the rewrite: through the egress gateway it comes back sealed under the caller's login
 * workspace (chatCompletionUnreadable, the `summary` answer: the reply as it is, no facts), and the
 * route's answer step re-encrypts it for the caller.
 */
import type { UnreadableString } from '@xyne/spec';
import { OrgLLMServiceAccountPurpose } from '@xyne/shared';
import { AgentsConfig } from '../config.js';
import { logLLMCallStart, logLLMError } from '../agentLogger.js';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
import { chatCompletionUnreadable } from '@/services/llm/llmTransport';

const AGENT_NAME = 'EmailQuickRewrite';

export interface EmailQuickRewriteContext {
  readonly userId?: string;
  /** The caller's login workspace: the rewrite is sealed under its keys. */
  readonly workspaceId: string;
}

export interface EmailQuickRewriteInput {
  /** The whole prompt, built by the dashboard (never empty: the route trims and requires it). */
  readonly query: string;
}

export interface EmailQuickRewriteOutput {
  readonly rewrittenText: UnreadableString;
}

/** Rewrites email text from the dashboard's prompt; the rewrite is sealed for `context.workspaceId`. */
export async function rewriteEmailText(
  input: EmailQuickRewriteInput,
  context: EmailQuickRewriteContext,
  agentsConfig?: AgentsConfig,
): Promise<EmailQuickRewriteOutput> {
  const cacConfig = agentsConfig ?? (await AgentsConfig.fetch());
  const modelName = cacConfig.emailQuickRewriteModelName;
  const credential = await orgLLMCredentialService.getCredentialByUserId(context.userId, OrgLLMServiceAccountPurpose.DEFAULT);
  if (!credential) {
    throw new Error('LiteLLM credentials are not configured for this organization');
  }

  logLLMCallStart(AGENT_NAME, modelName, 'ORG_LITELLM_SERVICE_ACCOUNT');
  try {
    const { reply } = await chatCompletionUnreadable(
      {
        credential,
        model: modelName,
        messages: [{ role: 'user', content: input.query }],
        workspaceId: context.workspaceId,
        options: { temperature: 0.3, chat_template_kwargs: { enable_thinking: false } },
        operation: 'email-quick-rewrite',
      },
      'summary',
    );
    return { rewrittenText: reply };
  } catch (error) {
    logLLMError(AGENT_NAME, error);
    throw error;
  }
}

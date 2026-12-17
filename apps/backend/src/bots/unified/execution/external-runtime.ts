/**
 * Unified Bot Framework - External Runtime
 *
 * Handles execution of external (config-based) bots via HTTP/SSE.
 * Uses pluggable adapters for SSE parsing and authentication.
 */

import type {
  BotCatalogEntry,
  BotExecutionContext,
  BotEvent,
  ExternalBotDefinition,
  ToolOutput,
} from '../types/index.js';
import type { ExecutionRequest } from '../orchestrator/execution-orchestrator.js';
import {
  createContentEvent,
  createSealedContentEvent,
  createToolOutputEvent,
  createDoneEvent,
  createErrorEvent,
  isExternalBot,
} from '../types/index.js';
import { sseParserRegistry } from '../adapters/index.js';
import { logger } from '@/utils/logger';
import { botStreamTextTemplate, joinTextTemplate } from '@xyne/spec';
import { UnreadableString } from '@xyne/spec';
import { type ExternalResponse, externalBody, isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';
import { gatewayAnswerUnreadable } from '@/services/callAi/gatewayLlm';
import { composeSafe } from '@/services/encryption/unreadableBuilder';

/**
 * External Bot Runtime
 *
 * Executes external bots via HTTP/SSE with pluggable adapters.
 */
class ExternalBotRuntime {
  /**
   * Execute an external bot
   * Returns an async generator of BotEvents
   */
  async *execute(
    entry: BotCatalogEntry,
    context: BotExecutionContext,
    request: ExecutionRequest
  ): AsyncGenerator<BotEvent> {
    const definition = entry.definition;

    if (!isExternalBot(definition)) {
      throw new Error('Expected external bot definition');
    }

    const { externalApi } = definition;

    const headers = this.buildHeaders(definition, context, request);

    try {
      // Build request: a sealed message is a whole value of the body (see buildRequestBody)
      const requestBody = await this.buildRequestBody(definition, context, request);

      // With the egress gateway on, the request goes through it (it opens the sealed values);
      // the answer comes back whole and is replayed as a stream below.
      if (isEgressGatewayOn()) {
        yield* this.executeViaGateway(definition, requestBody, headers, context);
        return;
      }

      // Make HTTP request
      const response = await fetch(externalApi.endpoint, {
        method: externalApi.method,
        headers: {
          'Content-Type': 'application/json',
          ...headers,
        },
        body: externalBody(requestBody),
        // External APIs must not hang the bot pipeline indefinitely
        signal: AbortSignal.timeout(120_000),
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`External API error: ${response.status} - ${errorText}`);
      }

      yield* this.consumeResponse(response, definition);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      logger.error(`[ExternalBotRuntime] Execution error for ${definition.id}:`, errorMessage);
      yield createErrorEvent(errorMessage);
    }
  }

  /**
   * Send the request through the egress gateway (bot-api target) and turn its answer into the
   * same events a direct response gives.
   */
  private async *executeViaGateway(
    definition: ExternalBotDefinition,
    requestBody: Record<string, unknown>,
    headers: Record<string, string>,
    context: BotExecutionContext
  ): AsyncGenerator<BotEvent> {
    const { externalApi } = definition;
    const delivered = await sendExternal({
      direct: { url: externalApi.endpoint, method: externalApi.method, headers },
      body: requestBody,
      workspaceId: context.triggerMessage?.workspaceId,
      timeoutMs: 120_000,
      operation: `external-bot:${definition.id}`,
    });
    if (delivered.status < 200 || delivered.status >= 300) {
      // The status only: the bot's answer is encrypted for the backend's lane.
      throw new Error(`External API error: ${delivered.status}`);
    }
    // The answer comes back encrypted for the backend's lane and is never opened here: it is
    // turned into the workspace's ciphertext and stored as the bot's message (sealed_content).
    // Tool outputs and in-stream errors are not read through the gateway.
    const workspaceId = context.triggerMessage?.workspaceId;
    if (!workspaceId) throw new Error('External bot reply: no workspace to store it under');
    const content = await this.sealedReply(definition, delivered, workspaceId);
    yield createSealedContentEvent(content);
    yield createDoneEvent();
  }

  /** The bot's reply text, sealed: the SSE stream joined by compose, or a JSON reply's text field. */
  private async sealedReply(
    definition: ExternalBotDefinition,
    delivered: ExternalResponse,
    workspaceId: string,
  ): Promise<UnreadableString> {
    const body = delivered.body;
    if (definition.externalApi.responseType === 'streaming' || typeof body === 'string') {
      // An SSE stream (or any non-JSON answer, a JSON string too) comes back as one string.
      const { sealed } = await gatewayAnswerUnreadable('botStreamReply', { ...delivered, body: { content: body } }, workspaceId);
      if (!sealed.content) throw new Error('External bot reply: no content');
      if (definition.externalApi.responseType !== 'streaming') return sealed.content;
      const built = await composeSafe({ template: botStreamTextTemplate, inputs: { reply: sealed.content } }, { workspaceId });
      if (built.unchanged) throw new Error('External bot reply: botStreamText compose returned unchanged');
      return built.value;
    }
    const { sealed } = await gatewayAnswerUnreadable('botJsonReply', delivered, workspaceId);
    const content = sealed.content ?? sealed.message ?? sealed.response ?? sealed.text;
    if (!content) throw new Error('External bot reply: no content, message, response or text field');
    return content;
  }

  private async *consumeResponse(response: Response, definition: ExternalBotDefinition): AsyncGenerator<BotEvent> {
    if (definition.externalApi.responseType === 'streaming') {
      yield* this.handleStreamingResponse(response, definition);
    } else {
      yield* this.handleNonStreamingResponse(response);
    }
  }

  /**
   * Handle streaming SSE response using pluggable parser
   */
  private async *handleStreamingResponse(
    response: Response,
    definition: ExternalBotDefinition
  ): AsyncGenerator<BotEvent> {
    if (!response.body) {
      throw new Error('No response body from external API');
    }

    // Get the appropriate SSE parser based on config
    const parserName = definition.externalApi.sseParser || 'default';
    const parser = sseParserRegistry.get(parserName);

    // Delegate to the parser
    yield* parser.parseStream(response.body.getReader());
  }

  /**
   * Handle non-streaming response
   */
  private async *handleNonStreamingResponse(response: Response): AsyncGenerator<BotEvent> {
    const data = await response.json();
    const { content, toolOutputs } = this.extractContentAndToolOutputs(data);

    if (content) {
      yield createContentEvent(content, content);
    }

    if (toolOutputs) {
      for (const output of toolOutputs) {
        yield createToolOutputEvent(output);
      }
    }

    yield createDoneEvent(content, undefined, toolOutputs);
  }

  /**
   * Extract content and tool outputs from response data
   */
  private extractContentAndToolOutputs(data: unknown): {
    content: string;
    toolOutputs?: ToolOutput[];
  } {
    if (typeof data === 'string') {
      return { content: data };
    }

    if (data && typeof data === 'object') {
      const obj = data as Record<string, unknown>;
      let content = '';

      // Extract content
      if (typeof obj.content === 'string') {
        content = obj.content;
      } else if (typeof obj.message === 'string') {
        content = obj.message;
      } else if (typeof obj.response === 'string') {
        content = obj.response;
      } else if (typeof obj.text === 'string') {
        content = obj.text;
      } else {
        content = JSON.stringify(data);
      }

      // Extract tool outputs
      let toolOutputs: ToolOutput[] | undefined;
      if (Array.isArray(obj.tool_outputs)) {
        toolOutputs = obj.tool_outputs as ToolOutput[];
      } else if (Array.isArray(obj.toolOutputs)) {
        toolOutputs = obj.toolOutputs as ToolOutput[];
      }

      return { content, toolOutputs };
    }

    return { content: JSON.stringify(data) };
  }

  /**
   * Build request body from template
   */
  private async buildRequestBody(
    definition: ExternalBotDefinition,
    context: BotExecutionContext,
    request: ExecutionRequest
  ): Promise<Record<string, unknown>> {
    const { externalApi } = definition;
    const template = externalApi.requestBodyTemplate || {
      message: '{{message}}',
    };

    const replaceOthers = (text: string) =>
      text
        .replace('{{userId}}', request.userId)
        .replace('{{userEmail}}', request.userEmail || '')
        .replace('{{userName}}', request.userName || '')
        .replace('{{channelId}}', request.channelId)
        .replace('{{conversationId}}', request.conversationId)
        .replace('{{sessionId}}', context.sessionId || '');

    // A sealed message fills `{{message}}` as a sealed value: the whole value when the template
    // string is just the placeholder, else a composed text (the other placeholders filled in).
    const fillMessage = async (text: string): Promise<string | UnreadableString> => {
      const message = request.message;
      if (!(message instanceof UnreadableString)) return replaceOthers(text.replace('{{message}}', message));
      const at = text.indexOf('{{message}}');
      if (at === -1) return replaceOthers(text);
      if (text === '{{message}}') return message;
      const workspaceId = context.triggerMessage?.workspaceId;
      if (!workspaceId) throw new Error('External bot request: no workspace for the sealed message');
      const composed = await composeSafe(
        {
          template: joinTextTemplate,
          inputs: {
            parts: [
              replaceOthers(text.slice(0, at)),
              { sealed: message },
              replaceOthers(text.slice(at + '{{message}}'.length)),
            ],
          },
        },
        { workspaceId }
      );
      return composed.unchanged ? replaceOthers(text) : composed.value;
    };

    const replacePlaceholders = async (obj: unknown): Promise<unknown> => {
      if (typeof obj === 'string') {
        return fillMessage(obj);
      }

      if (Array.isArray(obj)) {
        return Promise.all(obj.map(replacePlaceholders));
      }

      if (obj && typeof obj === 'object') {
        const result: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(obj)) {
          result[key] = await replacePlaceholders(value);
        }
        return result;
      }

      return obj;
    };

    const requestBody = (await replacePlaceholders(template)) as Record<string, unknown>;

    // Add session_id if available
    if (context.sessionId) {
      requestBody.session_id = context.sessionId;
    }

    return requestBody;
  }

  /**
   * Build headers for request
   */
  private buildHeaders(
    definition: ExternalBotDefinition,
    _context: BotExecutionContext,
    request: ExecutionRequest
  ): Record<string, string> {
    const { externalApi } = definition;
    const headers: Record<string, string> = {
      ...externalApi.headers,
    };

    // Add authentication
    switch (externalApi.authType) {
      case 'api_key':
        if (externalApi.authEnvVar) {
          const apiKey = process.env[externalApi.authEnvVar];
          logger.info(`[ExternalBotRuntime] API key auth - envVar: ${externalApi.authEnvVar}, key present: ${!!apiKey}`);
          if (apiKey) {
            const headerName = externalApi.authHeader || 'X-API-Key';
            headers[headerName] = apiKey;
            logger.info(`[ExternalBotRuntime] Added ${headerName} header`);
          } else {
            logger.warn(`[ExternalBotRuntime] API key not found in env: ${externalApi.authEnvVar}`);
          }
        }
        break;
    }

    // Add context headers
    headers['X-Xyne-User-Id'] = request.userId;
    headers['X-Xyne-Channel-Id'] = request.channelId;
    headers['X-Xyne-Conversation-Id'] = request.conversationId;
    if (request.userEmail) {
      headers['X-Xyne-User-Email'] = request.userEmail;
    }
    if (request.userName) {
      headers['X-Xyne-User-Name'] = request.userName;
    }

    return headers;
  }
}

// Export singleton instance
export const externalBotRuntime = new ExternalBotRuntime();

/**
 * What the backend did with an answer it can no longer read, moved here so the transformer does it
 * next to the plaintext (compose templates in enc-contracts/templates/gatewayAnswers.ts). Each is
 * the backend's own logic, unchanged; the backend keeps its copy for when the egress gateway is off.
 */
import { z } from 'zod';

/**
 * services/agents/utils.ts parseAgentOutput: `<think>` / `<thinking>` blocks removed, the `{…}`
 * span parsed and validated against `schema`. Throws as it does.
 */
export function parseAgentJson<T>(content: string, schema: z.ZodSchema<T>): T {
  let jsonContent = content.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();

  const jsonMatch = jsonContent.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    jsonContent = jsonMatch[0];
  }

  try {
    const parsed = JSON.parse(jsonContent);
    return schema.parse(parsed);
  } catch (error) {
    if (error instanceof z.ZodError) {
      const issues = error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join(', ');
      throw new Error(`Agent output validation failed: ${issues}`);
    } else if (error instanceof SyntaxError) {
      throw new Error(`Failed to parse agent output as JSON: ${error.message}`);
    } else {
      throw new Error(`Failed to parse agent output: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }
}

/** An external bot's `externalApi.responseType`. */
export type ExternalBotReplyType = 'streaming' | 'non_streaming';

type ReplyEvent =
  | { type: 'content'; content: string }
  | { type: 'tool_output'; toolOutput: unknown }
  | { type: 'error'; error: string }
  | { type: 'done' };

/**
 * bots/unified/adapters/sse-parser.ts BaseSseParser.parseStream, for an answer that arrives whole
 * (one chunk): the lines after the last newline stay in its buffer and are never parsed.
 */
function* sseEvents(text: string): Generator<ReplyEvent> {
  const lines = text.split('\n');
  lines.pop();

  const messageLines: string[] = [];
  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine) {
      if (messageLines.length > 0) {
        yield* sseMessage(messageLines);
        messageLines.length = 0;
      }
      continue;
    }
    if (trimmedLine.startsWith('event:') || trimmedLine.startsWith('data:')) {
      messageLines.push(trimmedLine);
    }
  }
  if (messageLines.length > 0) {
    yield* sseMessage(messageLines);
  }
  yield { type: 'done' };
}

/** BaseSseParser.parseMessage / parseLines / handleParsedData. */
function* sseMessage(lines: string[]): Generator<ReplyEvent> {
  let data: string | undefined;
  let parsedData: Record<string, unknown> | undefined;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('data:')) {
      const dataStr = trimmed.slice(5).trim();
      data = dataStr;
      if (dataStr && dataStr !== '[DONE]') {
        try {
          parsedData = JSON.parse(dataStr);
        } catch {
          // Not JSON, keep as raw string
        }
      }
    }
  }

  if (data === '[DONE]') return;

  if (parsedData) {
    if (parsedData.content && typeof parsedData.content === 'string') {
      yield { type: 'content', content: parsedData.content };
    }
    if (parsedData.error && typeof parsedData.error === 'string') {
      yield { type: 'error', error: parsedData.error };
    }
  } else if (data) {
    yield { type: 'content', content: data };
  }
}

/** external-runtime.ts handleNonStreamingResponse / extractContentAndToolOutputs (throws when the answer is not JSON). */
function* jsonEvents(text: string): Generator<ReplyEvent> {
  const data: unknown = JSON.parse(text);
  let content: string;
  let toolOutputs: unknown[] | undefined;

  if (typeof data === 'string') {
    content = data;
  } else if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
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
    if (Array.isArray(obj.tool_outputs)) {
      toolOutputs = obj.tool_outputs;
    } else if (Array.isArray(obj.toolOutputs)) {
      toolOutputs = obj.toolOutputs;
    }
  } else {
    content = JSON.stringify(data);
  }

  if (content) yield { type: 'content', content };
  for (const output of toolOutputs ?? []) yield { type: 'tool_output', toolOutput: output };
  yield { type: 'done' };
}

/** execution-orchestrator.ts serializeToolOutputsToHtml. */
function serializeToolOutputsToHtml(outputs: unknown[]): string {
  return outputs
    .map(output => {
      const toolData = JSON.stringify(output);
      const escapedData = toolData.replace(/"/g, '&quot;');
      return `<div data-bot-tool="true" data-tool-data="${escapedData}"></div>`;
    })
    .join('');
}

/**
 * The bot message an external bot's answer ends as: the events ExternalBotRuntime makes of it
 * (an error for a non-2xx status or an answer that does not parse), written as
 * ExecutionOrchestrator.wrapWithPersistence writes them. '' when they make no message.
 */
export function runExternalBotReply(text: string, status: number, responseType: ExternalBotReplyType): string {
  let fullContent = '';
  const toolOutputs: unknown[] = [];
  let message = '';

  const write = (event: ReplyEvent) => {
    switch (event.type) {
      case 'content':
        if (event.content) {
          fullContent += event.content;
          message = fullContent;
        }
        break;
      case 'tool_output':
        toolOutputs.push(event.toolOutput);
        break;
      case 'done':
        if (fullContent || toolOutputs.length > 0) {
          let finalContent = fullContent || 'No response generated';
          if (toolOutputs.length > 0) {
            finalContent = fullContent + serializeToolOutputsToHtml(toolOutputs.filter(Boolean));
          }
          message = finalContent;
        }
        break;
      case 'error':
        message = `Sorry, I encountered an error: ${event.error}`;
        break;
    }
  };

  try {
    if (status < 200 || status >= 300) {
      throw new Error(`External API error: ${status} - ${text}`);
    }
    for (const event of responseType === 'streaming' ? sseEvents(text) : jsonEvents(text)) write(event);
  } catch (error) {
    write({ type: 'error', error: error instanceof Error ? error.message : 'Unknown error' });
  }
  return message;
}

/** services/messageClassification RawTypeSchema / RawOutputSchema. */
const threadTypeSchema = z.union([
  z.string(),
  z.object({
    name: z.string().nullish(),
    sourceMessageIds: z.union([z.string(), z.array(z.string())]).nullish(),
  }),
]);
const threadTypesOutputSchema = z.object({
  threadTypes: z.union([threadTypeSchema, z.array(threadTypeSchema)]).nullish(),
});

/**
 * The thread-type classifier's reply read as services/messageClassification classifyThread reads
 * it: reasoning blocks stripped, the first JSON object parsed and validated. Its `threadTypes`,
 * still to coerce onto the vocabulary; null when the reply does not parse (classifyThread threw).
 */
export function readThreadTypesReply(output: string): { threadTypes: unknown } | null {
  const cleaned = output.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  try {
    const parsed = threadTypesOutputSchema.parse(JSON.parse(jsonMatch ? jsonMatch[0] : cleaned));
    return { threadTypes: parsed.threadTypes ?? null };
  } catch {
    return null;
  }
}

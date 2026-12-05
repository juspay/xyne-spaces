import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { fetchLiteLLM } from '@xyne/litellm-client';
import { OrgLLMServiceAccountPurpose } from '@xyne/shared';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';

// ─── LLMClient: one LiteLLM /chat/completions call ──────────────────────────────
// Takes the removed framework client's constructor and `generate` request, so the agents written
// against it run unchanged. Single-shot, no tools, no streaming: what those agents used.

export type LLMMessage = { role: 'system' | 'user' | 'assistant'; content: string | readonly MessageContentPart[] };

export const createUserMessage = (content: string): LLMMessage => ({ role: 'user', content });

export interface LLMClientConfig {
  provider: { type: 'litellm'; config: { apiKey: string; baseUrl: string; timeout?: number; retries?: number } };
  defaultModel: string;
  /** Used when a request sets none. */
  temperature?: number;
  /** Attempts in all; the gateway transport's own backoff (Retry-After, else 5s/15s/45s). */
  retry?: { maxAttempts: number; baseDelay?: number; maxDelay?: number; exponentialBackoff?: boolean };
}

export interface LLMGenerateRequest {
  messages: LLMMessage[];
  /** Sent first, as a system message. */
  systemPrompt?: string;
  model?: string;
  parameters?: { temperature?: number; maxTokens?: number; topP?: number };
  /** Extra body fields for the gateway, e.g. `chat_template_kwargs`. */
  extraBody?: Record<string, unknown>;
}

export interface LLMResponse {
  content: string;
  model: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  /** The model's reasoning, when the gateway returns it apart from the content. */
  thinking?: string;
  metadata: { requestId?: string; rawResponse: unknown };
}

/** The framework client's per-request timeout. */
const DEFAULT_TIMEOUT_MS = 30_000;
/** Retries when the caller sets none: most callers sit behind a synchronous request. */
const DEFAULT_RETRIES = 1;

export class LLMClient {
  constructor(private readonly config: LLMClientConfig) {}

  async generate(request: LLMGenerateRequest): Promise<LLMResponse> {
    const { apiKey, baseUrl, timeout, retries } = this.config.provider.config;
    const model = request.model ?? this.config.defaultModel;
    const messages = request.systemPrompt ? [{ role: 'system' as const, content: request.systemPrompt }, ...request.messages] : request.messages;
    const { maxTokens, topP } = request.parameters ?? {};
    const temperature = request.parameters?.temperature ?? this.config.temperature;
    const maxRetries = this.config.retry ? Math.max(0, this.config.retry.maxAttempts - 1) : (retries ?? DEFAULT_RETRIES);

    const response = await fetchLiteLLM(
      `${baseUrl.replace(/\/$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages,
          ...(temperature !== undefined && { temperature }),
          ...(maxTokens !== undefined && { max_tokens: maxTokens }),
          ...(topP !== undefined && { top_p: topP }),
          ...request.extraBody,
        }),
      },
      { timeoutMs: timeout ?? DEFAULT_TIMEOUT_MS, label: `llm:${model}`, ...(maxRetries !== undefined && { maxRetries }) },
    );
    if (!response.ok) {
      throw new Error(`LiteLLM error: ${response.status} ${(await response.text()).slice(0, 500)}`);
    }
    const data = (await response.json()) as {
      id?: string;
      model?: string;
      choices?: Array<{ message?: { content?: string | null; reasoning_content?: string | null } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const promptTokens = data.usage?.prompt_tokens ?? 0;
    const completionTokens = data.usage?.completion_tokens ?? 0;
    const message = data.choices?.[0]?.message;
    return {
      content: message?.content ?? '',
      model: data.model ?? model,
      usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
      ...(message?.reasoning_content && { thinking: message.reasoning_content }),
      metadata: { requestId: data.id, rawResponse: data },
    };
  }
}

// Resolves the org's LiteLLM credential (project account first, falling back to
// the user's) and builds a client for it — the shared spine every direct-LLM
// agent used to inline. Pass `projectId` (even null) to use the project→user
// chain; omit it for user-only resolution.
export async function resolveOrgLLMClient(opts: {
  modelName: string;
  userId: string;
  projectId?: string | null;
  purpose?: OrgLLMServiceAccountPurpose;
}): Promise<LLMClient> {
  const purpose = opts.purpose ?? OrgLLMServiceAccountPurpose.DEFAULT;
  const credential =
    ('projectId' in opts
      ? await orgLLMCredentialService.getCredentialByProjectId(opts.projectId ?? null, purpose)
      : null) ?? (await orgLLMCredentialService.getCredentialByUserId(opts.userId, purpose));

  if (!credential) {
    throw new Error('LiteLLM credentials are not configured for this organization');
  }

  return new LLMClient({
    provider: {
      type: 'litellm',
      config: { apiKey: credential.apiKey, baseUrl: credential.baseUrl },
    },
    defaultModel: opts.modelName,
  });
}

// ─── The JAF agent runtime, on LLMClient ────────────────────────────────────────
// The JAF runtime (@juspay-jaf/jaf) was removed: it depends on zod v3 internals, which blocks
// the zod 4 upgrade. The types below are the subset of JAF the agents compile against; `run` and
// `runStream` answer a tool-less agent with one LLMClient call, which is all those agents did.
// An agent with tools is refused.

export type TraceId = string & { readonly _brand: 'TraceId' };
export type RunId = string & { readonly _brand: 'RunId' };

export type Attachment = {
  readonly kind: 'image' | 'document' | 'file';
  readonly mimeType?: string;
  readonly name?: string;
  readonly url?: string;
  readonly data?: string;
  readonly format?: string;
  readonly useLiteLLMFormat?: boolean;
};

export type MessageContentPart =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image_url';
      readonly image_url: { readonly url: string; readonly detail?: 'low' | 'high' | 'auto' };
    }
  | { readonly type: 'file'; readonly file: { readonly file_id: string; readonly format?: string } };

export type Message = {
  readonly role: 'user' | 'assistant' | 'tool';
  readonly content: string | readonly MessageContentPart[];
  readonly attachments?: readonly Attachment[];
  readonly tool_call_id?: string;
};

export type ModelConfig = {
  readonly name?: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
};

export type Tool<A, Ctx> = {
  readonly schema: {
    readonly name: string;
    readonly description: string;
    readonly parameters: z.ZodType<A>;
  };
  readonly execute: (args: A, context: Readonly<Ctx>) => Promise<string>;
};

export type Agent<Ctx, Out> = {
  readonly name: string;
  readonly instructions: (state: Readonly<RunState<Ctx>>) => string;
  readonly tools?: readonly Tool<any, Ctx>[];
  readonly outputCodec?: z.ZodType<Out>;
  readonly modelConfig?: ModelConfig;
};

export type RunState<Ctx> = {
  readonly runId: RunId;
  readonly traceId: TraceId;
  readonly messages: readonly Message[];
  readonly currentAgentName: string;
  readonly context: Readonly<Ctx>;
  readonly turnCount: number;
};

export type JAFError = { readonly _tag: string; readonly [key: string]: unknown };

export type RunOutcome<Out> =
  | { readonly status: 'completed'; readonly output: Out }
  | { readonly status: 'error'; readonly error: JAFError }
  | { readonly status: 'interrupted'; readonly interruptions: readonly unknown[] };

export type RunResult<Out> = {
  readonly finalState: RunState<any>;
  readonly outcome: RunOutcome<Out>;
};

export type TraceEvent =
  | { type: 'llm_call_start'; data: { model?: string } }
  | { type: 'llm_call_end'; data: { choice?: { message?: { content?: string | null } } } }
  | { type: 'assistant_message'; data: { message?: { content?: string | readonly MessageContentPart[] | null } } }
  | { type: 'tool_call_start'; data: { toolName: string } }
  | { type: 'tool_call_end'; data: { toolName: string; result?: string } }
  | { type: 'final_output'; data: { output: unknown } }
  | { type: 'run_end'; data: { outcome: RunOutcome<unknown> } }
  | { type: 'other'; data: Record<string, unknown> };

export interface ModelProvider<Ctx> {
  readonly _context?: Ctx;
  readonly baseUrl?: string;
  readonly apiKey?: string;
}

export type RunConfig<Ctx> = {
  readonly agentRegistry: ReadonlyMap<string, Agent<Ctx, any>>;
  readonly modelProvider: ModelProvider<Ctx>;
  readonly maxTurns?: number;
  readonly modelOverride?: string;
  readonly onEvent?: (event: TraceEvent) => void;
};

export const generateRunId = (): RunId => randomUUID() as RunId;
export const generateTraceId = (): TraceId => randomUUID() as TraceId;

export function makeLiteLLMProvider(baseUrl: string, apiKey: string): ModelProvider<any> {
  return { baseUrl, apiKey };
}

/** An attachment as a chat content part: images inline, documents and files as LiteLLM `file` parts. */
function attachmentPart(attachment: Attachment): Record<string, unknown> {
  const dataUrl = attachment.data ? `data:${attachment.mimeType ?? 'application/octet-stream'};base64,${attachment.data}` : undefined;
  if (attachment.kind === 'image') return { type: 'image_url', image_url: { url: attachment.url ?? dataUrl } };
  return {
    type: 'file',
    file: {
      ...(dataUrl ? { file_data: dataUrl } : { file_id: attachment.url }),
      ...(attachment.format && { format: attachment.format }),
      ...(attachment.name && { filename: attachment.name }),
    },
  };
}

function toLLMMessage(message: Message): LLMMessage {
  const role = message.role === 'tool' ? 'user' : message.role;
  if (!message.attachments?.length) return { role, content: message.content };
  const parts: MessageContentPart[] =
    typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : [...message.content];
  // Only images and supported documents are sent; other files are named in the text and the gateway rejects them.
  const sendable = message.attachments.filter((attachment) => attachment.kind !== 'file');
  return { role, content: [...parts, ...(sendable.map(attachmentPart) as unknown as MessageContentPart[])] };
}

/** Agent runs are longer than a single classification call: the summariser reads whole threads. */
const AGENT_TIMEOUT_MS = 120_000;

/** One run: the trace events JAF emitted for a single LLM turn, then the run's result. */
async function runOnce<Ctx, Out>(state: RunState<Ctx>, config: RunConfig<Ctx>, emit: (event: TraceEvent) => void): Promise<RunResult<Out>> {
  const finish = (outcome: RunOutcome<Out>): RunResult<Out> => {
    emit({ type: 'run_end', data: { outcome } });
    return { finalState: state, outcome };
  };
  const agent = config.agentRegistry.get(state.currentAgentName);
  if (!agent) return finish({ status: 'error', error: { _tag: 'AgentNotFound', agentName: state.currentAgentName } });
  if (agent.tools?.length) return finish({ status: 'error', error: { _tag: 'ToolsNotSupported', agentName: agent.name } });
  const { baseUrl, apiKey } = config.modelProvider;
  if (!baseUrl || !apiKey) return finish({ status: 'error', error: { _tag: 'ModelProviderNotConfigured' } });

  const model = config.modelOverride ?? agent.modelConfig?.name;
  if (!model) return finish({ status: 'error', error: { _tag: 'ModelNotConfigured', agentName: agent.name } });

  emit({ type: 'llm_call_start', data: { model } });
  let content: string;
  try {
    const client = new LLMClient({ provider: { type: 'litellm', config: { apiKey, baseUrl, timeout: AGENT_TIMEOUT_MS } }, defaultModel: model });
    const response = await client.generate({
      messages: state.messages.map(toLLMMessage),
      systemPrompt: agent.instructions(state),
      parameters: { temperature: agent.modelConfig?.temperature, maxTokens: agent.modelConfig?.maxTokens },
    });
    content = response.content;
  } catch (error) {
    return finish({ status: 'error', error: { _tag: 'ModelBehaviorError', detail: error instanceof Error ? error.message : String(error) } });
  }
  emit({ type: 'llm_call_end', data: { choice: { message: { content } } } });
  emit({ type: 'assistant_message', data: { message: { content } } });

  let output: Out;
  if (agent.outputCodec) {
    const json = content.replace(/<think>[\s\S]*?<\/think>/gi, '').match(/\{[\s\S]*\}/)?.[0];
    let candidate: unknown;
    try {
      candidate = json ? JSON.parse(json) : undefined;
    } catch {
      candidate = undefined;
    }
    const parsed = agent.outputCodec.safeParse(candidate);
    if (!parsed.success) return finish({ status: 'error', error: { _tag: 'DecodeError', errors: parsed.error.issues } });
    output = parsed.data;
    emit({ type: 'final_output', data: { output } });
  } else {
    output = content as Out;
  }
  return finish({ status: 'completed', output });
}

export async function run<Ctx, Out = string>(state: RunState<Ctx>, config: RunConfig<Ctx>): Promise<RunResult<Out>> {
  return runOnce<Ctx, Out>(state, config, (event) => config.onEvent?.(event));
}

export async function* runStream<Ctx>(state: RunState<Ctx>, config: RunConfig<Ctx>): AsyncGenerator<TraceEvent, void, unknown> {
  const events: TraceEvent[] = [];
  await runOnce(state, config, (event) => {
    config.onEvent?.(event);
    events.push(event);
  });
  yield* events;
}

/** JAF mapped its trace ids to OTel trace ids; with no runtime there is nothing to map. */
export function getOtelTraceId(_jafTraceId: string): string | undefined {
  return undefined;
}

type AttachmentParams = {
  readonly name?: string;
  readonly url?: string;
  readonly data?: string | Buffer;
  readonly mimeType?: string;
  readonly format?: string;
};

function buildAttachment(kind: Attachment['kind'], params: AttachmentParams): Attachment {
  const data = typeof params.data === 'string' ? params.data : params.data?.toString('base64');
  if (!params.url && !data) {
    throw new Error(`${kind} attachment must have either url or data`);
  }
  return { kind, mimeType: params.mimeType, name: params.name, url: params.url, data, format: params.format };
}

export const makeImageAttachment = (params: AttachmentParams): Attachment => buildAttachment('image', params);
export const makeDocumentAttachment = (params: AttachmentParams): Attachment => buildAttachment('document', params);
export const makeFileAttachment = (params: AttachmentParams): Attachment => buildAttachment('file', params);

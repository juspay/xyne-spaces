/**
 * The fetch the workflow client is given (workflowClient.ts): every workflow call through
 * `apiInstance` (apiFetch), with the workflow forms sealed on the way out and the JSON texts and
 * event streams the response decryption does not reach decrypted on the way back.
 */
import { apiFetch, apiFetchFile } from '../services/clients/apiClient';
import { decryptResponseText } from '../services/encryptionInterceptors';
import { logger } from '../utils/logger';

/** `value` with every JSON text in it (an object or a list kept as a string) decrypted as the JSON it is. */
export async function openJsonTexts(value: unknown): Promise<unknown> {
  if (typeof value === 'string') {
    if (!(value.startsWith('{') || value.startsWith('[')) || !value.includes('ENC:')) return value;
    try {
      // A JSON text may hold another (a reply body inside a step's data): opened the same way.
      return JSON.stringify(await openJsonTexts(JSON.parse(await decryptResponseText(value))));
    } catch (error) {
      // Shown as it came (encrypted) rather than failing the whole answer; never logged with its text.
      logger.warn('[workflows] a JSON text in a workflow answer could not be decrypted', {
        error: error instanceof Error ? error.name : 'unknown',
      });
      return value;
    }
  }
  if (Array.isArray(value)) return Promise.all(value.map(openJsonTexts));
  if (value && typeof value === 'object') {
    const entries = await Promise.all(
      Object.entries(value).map(async ([key, inner]) => [key, await openJsonTexts(inner)] as const),
    );
    return Object.fromEntries(entries);
  }
  return value;
}

/** One server-sent event's text with its `data` decrypted; a comment (keepalive) and anything without data as it is. */
async function openEventText(raw: string): Promise<string> {
  if (!raw.includes('ENC:')) return raw;
  const lines = raw.split('\n');
  const data = lines
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(line.startsWith('data: ') ? 6 : 5));
  if (data.length === 0) return raw;
  // An event's data is one JSON object: opened as any JSON text is.
  const opened = String(await openJsonTexts(data.join('\n')));
  return [
    ...lines.filter(line => !line.startsWith('data:')),
    ...opened.split('\n').map(line => `data: ${line}`),
  ].join('\n');
}

/**
 * An event stream (a run's live updates) with each event's data decrypted, in the order the
 * events arrived. The workflow client reads its streams through this fetch, so the run viewer
 * gets readable events the same way every other workflow call gets a readable answer.
 */
export function openEventStream(response: Response): Response {
  if (!response.body) return response;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';
  const body = new ReadableStream<Uint8Array>({
    async pull(controller): Promise<void> {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          // A last event the stream ended without a blank line after.
          buffer = (buffer + decoder.decode()).replace(/\r\n/g, '\n');
          if (buffer.trim())
            controller.enqueue(encoder.encode(`${await openEventText(buffer)}\n\n`));
          controller.close();
          return;
        }
        // Normalised as joined: a CRLF can be split across two chunks.
        buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';
        if (events.length === 0) continue;
        for (const event of events)
          controller.enqueue(encoder.encode(`${await openEventText(event)}\n\n`));
        return;
      }
    },
    cancel(reason): Promise<void> {
      return reader.cancel(reason);
    },
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

const asJsonText = (value: unknown): unknown =>
  value === undefined || value === null ? value : JSON.stringify(value);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * The requests that carry a workflow form: the run form, a saved draft, a wait step's form, a
 * conversation turn's values and page context, and a rerun's step input. Their fields are the workflow's own, known only at
 * runtime, so the manifest cannot name them: each form goes as one JSON text, which the request
 * encryption then encrypts like any other text, and the backend has it split by the encryption
 * service before the workflow engine reads it (backend workflowsV2/encryption/workflowForm.ts).
 */
const SEALED_FORMS: ReadonlyArray<{
  method: string;
  path: RegExp;
  seal: (body: Record<string, unknown>) => Record<string, unknown>;
}> = [
  {
    method: 'POST',
    path: /\/workflows-v2\/workflows\/[^/]+\/trigger$/,
    seal: body => ({ input: asJsonText(body) }),
  },
  {
    method: 'POST',
    path: /\/workflows-v2\/workflows\/[^/]+\/trigger-drafts$/,
    seal: body => ({ ...body, data: asJsonText(body['data']) }),
  },
  {
    method: 'PUT',
    path: /\/workflows-v2\/workflows\/[^/]+\/trigger-drafts\/[^/]+$/,
    seal: body => ({ ...body, data: asJsonText(body['data']) }),
  },
  {
    method: 'POST',
    path: /\/workflows-v2\/executions\/[^/]+\/resume$/,
    seal: body =>
      isRecord(body['data']) && body['data']['data'] !== undefined
        ? { ...body, data: { ...body['data'], data: asJsonText(body['data']['data']) } }
        : body,
  },
  {
    method: 'POST',
    path: /\/workflows-v2\/conversations$/,
    seal: body => ({
      ...body,
      values: asJsonText(body['values']),
      context: asJsonText(body['context']),
    }),
  },
  // A step's input: split by the manifest's run data rule, so the words the engine reads stay plain.
  {
    method: 'POST',
    path: /\/workflows-v2\/executions\/[^/]+\/rerun$/,
    seal: body => ({ ...body, configOverrides: asJsonText(body['configOverrides']) }),
  },
];

/** `init` with its workflow form sealed as one JSON text (SEALED_FORMS); any other request as it is. */
export function withSealedForm(
  url: string,
  init: RequestInit | undefined,
): RequestInit | undefined {
  if (
    typeof init?.body !== 'string' ||
    !(new Headers(init.headers).get('content-type') ?? '').includes('application/json')
  )
    return init;
  const method = (init.method ?? 'GET').toUpperCase();
  const pathname = new URL(url, window.location.origin).pathname;
  const rule = SEALED_FORMS.find(r => r.method === method && r.path.test(pathname));
  if (!rule) return init;
  const body: unknown = JSON.parse(init.body);
  return isRecord(body) ? { ...init, body: JSON.stringify(rule.seal(body)) } : init;
}

/**
 * The workflow form sealed (withSealedForm), then `apiFetch`, then an event stream's events
 * decrypted (openEventStream), and for a JSON answer the encrypted values inside JSON kept as text:
 * a run's step `data` and `context` are JSON text, where the response decryption (whole string
 * values only) does not look.
 *
 * A file (`/attachments`) is bytes, not JSON: it is read by `apiFetchFile`, whose file encryption
 * interceptors ask for it as a transit container and open it, so the backend never serves a
 * workflow file as plaintext to the browser. An upload (`/uploads`) goes through `apiFetch`, whose
 * file encryption interceptor sends its files as transit containers.
 */
export async function workflowFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = input instanceof Request ? input.url : input.toString();
  const isDownload =
    (init?.method ?? 'GET').toUpperCase() === 'GET' &&
    new URL(url, window.location.origin).pathname.endsWith('/workflows-v2/attachments');
  if (isDownload) return apiFetchFile(url, init);
  const response = await apiFetch(input, withSealedForm(url, init));
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/event-stream')) return openEventStream(response);
  if (!contentType.includes('application/json')) return response;
  const text = await response.clone().text();
  if (!text.includes('ENC:')) return response;
  const body = JSON.stringify(await openJsonTexts(JSON.parse(text)));
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

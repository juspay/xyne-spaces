/**
 * How a workflow step's outside call leaves when it carries text the worker cannot read.
 *
 * A run's values are sealed (storedRunJson.ts), and an HTTP or classifier step may send one out:
 * `{"note": "{{trigger.note}}"}`. The outside service must get the text, and this worker must not
 * read it. So such a request goes the way the backend's own sealed requests go
 * (services/encryption/egress.ts): the encryption service seals it for the egress gateway
 * (`seal-event`, target `request`), the gateway opens the sealed values, makes the call and
 * encrypts every string of the answer, and the encryption service turns those into workspace
 * ciphertext (storeGatewayReply). The step gets an ordinary Response whose text is ciphertext;
 * status, numbers and booleans are as the service answered.
 *
 * A request with no sealed value in it is the SDK's to send (DefaultApiAdapter: public addresses
 * only, through the deployment's egress proxy), as before.
 *
 * What the gateway takes, and so what a sealed request may be:
 *   - in the body: sealed values in JSON, each a whole string value (text the engine joined a
 *     sealed value into is made one first, embeddedSealed.ts), or the whole body when it is not
 *     JSON.
 *   - in the URL: sealed values in the path or the query, never in the address (scheme, host,
 *     port): the URL goes as pieces (`urlParts`), and the encryption service opens and
 *     percent-encodes each sealed piece.
 *   - in a header: the whole value sealed. Text with a sealed value in it is made one sealed
 *     value before the step runs (prepareSealedHttpRequests): a header cannot carry the marks.
 *     A credential the step applied goes as the encryption service builds it, never joined here:
 *     `Bearer <ciphertext>` as parts, `Basic base64(username:<ciphertext>)` as the username and
 *     the sealed password. A credential's secret opens only for a request to one of its hosts
 *     (encryption/sealedCredential.ts); to any other host the request is refused.
 *   - https, a public address, GET / POST / PUT / PATCH / DELETE.
 *   - the answer's status, body and headers come back, every string and header value as
 *     ciphertext. The gateway follows redirects itself (checking each hop as the first), so this
 *     worker never needs a readable `Location`; with the step's `followRedirects: false` it
 *     follows none and the redirect comes back as the answer.
 *   - a JSON or text body. A form-encoded or multipart body cannot carry a sealed value: the step
 *     is refused before it sends anything (prepareSealedHttpRequests), never sent with ciphertext.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { DefaultApiAdapter, type ApiCallContext } from '@xyne/workflow-sdk';
import { config } from '@/config/env';
import {
  EgressGatewayRefusal,
  deliverThroughGateway,
  isEgressGatewayOn,
  type GatewayDelivery,
} from '@/services/encryption/egress';
import { ProviderRequestError } from '@/services/encryption/provider';
import type { SealEventTarget } from '@/services/encryption/types';
import {
  STORED_CIPHERTEXT_PATTERN,
  URL_CLOSE,
  URL_OPEN,
  holdsEmbeddedSealed,
  joinSealedTexts,
  markSealed,
  urlPieceCiphertext,
} from '../encryption/embeddedSealed';
import {
  isStorageCiphertext,
  storeGatewayReply,
  workflowTransitRequired,
} from '../encryption/workflowTransit';
import { attrsOf, mapStrings, stringsOf } from '../utils';

export class SealedRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealedRequestError';
  }
}

/** Headers the gateway sets itself and refuses from a seal (transit-proxy egress, BLOCKED_HEADERS). */
const GATEWAY_HEADERS: ReadonlySet<string> = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'expect',
  'accept-encoding',
]);
const GATEWAY_METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
/** Statuses a Response cannot carry a body with. */
const NO_BODY_STATUS: ReadonlySet<number> = new Set([204, 205, 304]);
/** The redirects the gateway follows for a step (the HTTP step's own limit). */
const GATEWAY_REDIRECTS = 5;
/** The running HTTP step's `followRedirects`, set by prepareSealedHttpRequests around its request. */
const stepRedirects = new AsyncLocalStorage<{ follow: boolean }>();
/** Answer headers the step's Response does not take from the target: this adapter sets the content type, and the rest describe a body or a hop that is not the one handed on. */
const DROPPED_ANSWER_HEADERS: ReadonlySet<string> = new Set([
  'content-type',
  'content-length',
  'content-encoding',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'location',
]);

/** The `request` target as this adapter seals it (the encryption service's seal-event). */
type RequestTarget = Extract<SealEventTarget, { type: 'request' }> & {
  /** The URL in pieces: plain text, or one whole sealed value, which is opened and percent-encoded. */
  urlParts?: string[];
  /** A GET's JSON answer keeps its shape, each string encrypted. */
  replyJson?: boolean;
  /** The answer's headers come back too, each value encrypted. */
  replyHeaders?: boolean;
  /** How many redirects the gateway follows itself. */
  followRedirects?: number;
};

/** Ciphertext somewhere in `text` (a whole value, or inside longer text). */
const holdsCiphertext = (text: string): boolean => text.includes('ENC:v1|');
const sealedIn = (text: string): boolean => holdsCiphertext(text) || holdsEmbeddedSealed(text);

/** A sealed value in a URL: as it is in the path, percent-encoded in a query the step built; the marks around it always percent-encoded. */
const URL_CIPHERTEXT = /ENC(?::|%3A)v1(?:\||%7C)/i;
const URL_MARKED = new RegExp(`${URL_OPEN}(.*?)${URL_CLOSE}`, 'gi');
/** A stored value inside a header's other text, as a step writes a credential: `Bearer <ciphertext>`. */
const HEADER_CIPHERTEXT = new RegExp(STORED_CIPHERTEXT_PATTERN, 'g');
/** `Bearer <ciphertext>`: plain text, then one whole stored value, as a step writes a bearer or endpoint & key credential. */
const PREFIXED_CIPHERTEXT = new RegExp(`^([^\\uE000\\uE001]*?)(${STORED_CIPHERTEXT_PATTERN})$`);

/** `Authorization: Basic base64(username:<ciphertext>)`, as a step writes a basic credential: its username and sealed password. */
function sealedBasic(name: string, value: string): { username: string; password: string } | null {
  if (name.toLowerCase() !== 'authorization' || !/^basic /i.test(value)) return null;
  let decoded: string;
  try {
    decoded = atob(value.slice('basic '.length).trim());
  } catch {
    return null;
  }
  const colon = decoded.indexOf(':');
  const password = colon === -1 ? '' : decoded.slice(colon + 1);
  return isStorageCiphertext(password) ? { username: decoded.slice(0, colon), password } : null;
}

/** `Authorization: <plain>` + one whole stored value, as parts the encryption service opens and joins. */
function authorizationParts(name: string, value: string): string[] | null {
  if (name.toLowerCase() !== 'authorization') return null;
  const match = PREFIXED_CIPHERTEXT.exec(value);
  if (!match || holdsCiphertext(match[1])) return null;
  return match[1] === '' ? [match[2]] : [match[1], match[2]];
}

const sealedInUrl = (url: string): boolean => {
  const upper = url.toUpperCase();
  return URL_CIPHERTEXT.test(url) || upper.includes(URL_OPEN) || upper.includes(URL_CLOSE);
};

/**
 * `url` cut into plain pieces and whole sealed values, in order. A sealed value sits in a URL
 * two ways: marked, where the engine wrote it into the author's text (`/orders/{{trigger.id}}`),
 * or as a whole query value (a `queryParams` entry that is one reference).
 */
function urlParts(url: string): string[] {
  const found: { start: number; end: number; ciphertext: string }[] = [];
  for (const match of url.matchAll(URL_MARKED)) {
    const ciphertext = urlPieceCiphertext(match[1]);
    if (ciphertext)
      found.push({ start: match.index, end: match.index + match[0].length, ciphertext });
  }
  const queryStart = url.indexOf('?');
  if (queryStart !== -1) {
    const queryEnd =
      url.indexOf('#', queryStart) === -1 ? url.length : url.indexOf('#', queryStart);
    let at = queryStart + 1;
    for (const pair of url.slice(at, queryEnd).split('&')) {
      const equals = pair.indexOf('=');
      const ciphertext = equals === -1 ? null : urlPieceCiphertext(pair.slice(equals + 1));
      if (ciphertext) found.push({ start: at + equals + 1, end: at + pair.length, ciphertext });
      at += pair.length + 1;
    }
  }
  found.sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let last = 0;
  for (const { start, end, ciphertext } of found) {
    parts.push(url.slice(last, start), ciphertext);
    last = end;
  }
  parts.push(url.slice(last));
  // The address is the author's plain text: the first piece reaches into the path or the query.
  const addressEnd = url.indexOf('/', 'https://'.length);
  if (found.length > 0 && (addressEnd === -1 || found[0].start <= addressEnd)) {
    throw new SealedRequestError(
      `The URL's address holds encrypted content. An encrypted value can be in the path or the query, not in the host.`
    );
  }
  if (parts.some((part, index) => index % 2 === 0 && sealedInUrl(part))) {
    throw new SealedRequestError(
      `The URL holds encrypted content where it cannot be sent from. Use a {{reference}} in the path or as a whole query value.`
    );
  }
  return parts.filter((part, index) => index % 2 === 1 || part !== '');
}

function workspaceOf(context: ApiCallContext): string {
  const workspaceId = attrsOf(context.attributes)?.workspaceId;
  if (!workspaceId)
    throw new SealedRequestError("a request with encrypted content needs the workflow's workspace");
  return workspaceId;
}

/**
 * The request body as the gateway takes it: JSON whose sealed values are whole string values, or
 * (`rawBody`) one sealed value sent as its text. Text the engine joined sealed values into is
 * made one ciphertext by the encryption service.
 */
async function gatewayBody(
  text: string,
  workspaceId: string
): Promise<{ body: string; rawBody: boolean }> {
  let parsed: unknown;
  let isJson = true;
  try {
    parsed = JSON.parse(text);
  } catch {
    isJson = false;
  }
  if (!isJson || typeof parsed === 'string') {
    const [joined] = await joinSealedTexts([isJson ? (parsed as string) : text], workspaceId);
    if (!isStorageCiphertext(joined))
      throw new SealedRequestError(
        'the request body holds encrypted content that cannot be sent as it is'
      );
    return { body: JSON.stringify(joined), rawBody: true };
  }
  const joined = await joinSealedTexts(stringsOf(parsed), workspaceId);
  let at = 0;
  const body = mapStrings(parsed, () => joined[at++]);
  // Whole values only: ciphertext left inside longer text would reach the service as ciphertext.
  const stray = stringsOf(body).find(
    (value) => holdsCiphertext(value) && !isStorageCiphertext(value)
  );
  if (stray !== undefined)
    throw new SealedRequestError(
      'the request body holds encrypted content inside other text; use a {{reference}} for the whole value'
    );
  return { body: JSON.stringify(body), rawBody: false };
}

export class SpacesApiAdapter extends DefaultApiAdapter {
  override async callApi(
    url: string,
    init: RequestInit,
    context: ApiCallContext
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    const body = init.body;
    const sealedHeaders = [...headers.entries()].filter(
      ([name, value]) => sealedIn(value) || sealedBasic(name, value) !== null
    );
    // A form-encoded body percent-encodes a sealed value; it cannot be sent through the gateway.
    if (typeof body === 'string' && URL_CIPHERTEXT.test(body) && !sealedIn(body))
      throw new SealedRequestError(FORM_BODY_REFUSAL);
    const sealedBody = typeof body === 'string' && sealedIn(body);
    const sealedUrl = sealedInUrl(url);
    if (!sealedUrl && sealedHeaders.length === 0 && !sealedBody)
      return super.callApi(url, init, context);

    if (!isEgressGatewayOn())
      throw new SealedRequestError(
        `The request holds encrypted content and this deployment has no egress gateway to send it through`
      );
    const method = (init.method ?? 'GET').toUpperCase();
    if (!GATEWAY_METHODS.has(method))
      throw new SealedRequestError(`A ${method} request cannot carry encrypted content`);
    if (!url.startsWith('https://'))
      throw new SealedRequestError(`A request with encrypted content goes to https addresses only`);
    const workspaceId = workspaceOf(context);
    // A credential the step applied goes as the encryption service builds it (never joined here,
    // so its hosts are checked where it is opened).
    const credentialHeaders = new Map<
      string,
      string[] | { basic: { username: string; password: string } }
    >();
    for (const [name, value] of sealedHeaders) {
      const basic = sealedBasic(name, value);
      const parts = basic ? null : authorizationParts(name, value);
      if (basic) credentialHeaders.set(name, { basic });
      else if (parts && parts.length > 1) credentialHeaders.set(name, parts);
    }
    // Any other header that holds a sealed value inside other text is made one sealed value; the
    // encryption service opens a whole value only.
    const cut = sealedHeaders.filter(
      ([name, value]) =>
        !credentialHeaders.has(name) && !isStorageCiphertext(value) && !holdsEmbeddedSealed(value)
    );
    const joinedCut = await joinSealedTexts(
      cut.map(([, value]) =>
        value.replace(HEADER_CIPHERTEXT, (ciphertext) => markSealed(ciphertext))
      ),
      workspaceId
    );
    cut.forEach(([name], index) => headers.set(name, joinedCut[index]));
    const cutHeader = [...headers.entries()].find(
      ([name, value]) =>
        !credentialHeaders.has(name) && sealedIn(value) && !isStorageCiphertext(value)
    )?.[0];
    if (cutHeader)
      throw new SealedRequestError(
        `The "${cutHeader}" header holds encrypted content inside other text that could not be joined`
      );
    if (body !== undefined && body !== null && typeof body !== 'string') {
      throw new SealedRequestError(
        `A request with encrypted content can carry a text body only (JSON, text or form-encoded)`
      );
    }

    // No body: one empty text, sent as it is (a GET sends none at all).
    const sent =
      typeof body === 'string' && method !== 'GET'
        ? await gatewayBody(body, workspaceId)
        : { body: '""', rawBody: true };
    const targetHeaders: NonNullable<RequestTarget['headers']> = {};
    headers.forEach((value, name) => {
      if (!GATEWAY_HEADERS.has(name.toLowerCase()) && !name.toLowerCase().startsWith('proxy-'))
        targetHeaders[name] = credentialHeaders.get(name) ?? value;
    });
    const target: RequestTarget = {
      type: 'request',
      url,
      ...(sealedUrl && { urlParts: urlParts(url) }),
      method,
      headers: targetHeaders,
      ...(sent.rawBody && { rawBody: true }),
      replyJson: true,
      replyHeaders: true,
      // Absent, the gateway follows none.
      ...(stepRedirects.getStore()?.follow !== false && { followRedirects: GATEWAY_REDIRECTS }),
    };
    let delivered: GatewayDelivery;
    try {
      delivered = await deliverThroughGateway({
        operation: 'workflow.http',
        target,
        body: sent.body,
        workspaceId,
        signal: init.signal ?? AbortSignal.timeout(config.internal.transitProxyEgressTimeoutMs),
      });
    } catch (error) {
      // A credential sent to a host it does not name: the encryption service refused to open it.
      if (
        error instanceof ProviderRequestError &&
        (error.body as { code?: unknown } | undefined)?.code === 'ENC_CREDENTIAL_HOST'
      ) {
        throw new SealedRequestError(
          `The credential is not allowed for ${new URL(url).hostname}. Someone who can manage the credential can add this host to it.`
        );
      }
      // The gateway's own errors are short reasons, never request text (deliverThroughGateway logs the refusal).
      if (!(error instanceof EgressGatewayRefusal)) throw error;
      throw new SealedRequestError(
        `The egress gateway refused the request (${error.status}): ${error.reason}`
      );
    }
    // A status a Response cannot carry (none, 1xx, beyond 599) is the gateway's fault, said as such.
    const status = delivered.status;
    if (typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status > 599) {
      throw new SealedRequestError(
        `The egress gateway answered with no usable status (${String(status)})`
      );
    }
    const answerHeaders = Object.entries(
      delivered.headers && typeof delivered.headers === 'object' ? delivered.headers : {}
    ).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && !DROPPED_ANSWER_HEADERS.has(entry[0].toLowerCase())
    );

    // Every string of the answer, and every header value, is encrypted for the gateway's lane: each becomes workspace ciphertext, in its place.
    const bodyStrings = stringsOf(delivered.body);
    const stored = await storeGatewayReply(
      [...bodyStrings, ...answerHeaders.map(([, value]) => value)],
      workspaceId
    );
    let at = 0;
    const answer = mapStrings(delivered.body, () => stored[at++]);
    const outHeaders = new Headers();
    answerHeaders.forEach(([name], index) => {
      try {
        outHeaders.set(name, stored[bodyStrings.length + index]);
      } catch {
        // A header name the platform refuses: left out, the answer still stands.
      }
    });
    if (NO_BODY_STATUS.has(status) || answer === null || answer === undefined)
      return new Response(null, { status, headers: outHeaders });
    outHeaders.set(
      'content-type',
      typeof answer === 'string' ? 'text/plain; charset=utf-8' : 'application/json'
    );
    return new Response(typeof answer === 'string' ? answer : JSON.stringify(answer), {
      status,
      headers: outHeaders,
    });
  }
}

const FORM_BODY_REFUSAL =
  'A form-encoded or multipart body cannot carry encrypted content. Send it as a JSON body, or use the value in the URL or a header.';

/**
 * Turned off while run data is encrypted: a file's name is sealed in the run, so the part would
 * carry `filename="ENC:v1|…"`, and its contents are an encrypted container this worker cannot
 * open. Comes back when the encryption service builds the upload from the file's reference.
 */
const FILE_UPLOAD_REFUSAL =
  'File attachments in an HTTP request are not available yet with encryption on. Remove the files from the form-data body.';

/** Whether a multipart body attaches any file: an enabled entry of `files` with a value. */
function attachesFiles(body: unknown): boolean {
  const { mode, files } = (body ?? {}) as { mode?: unknown; files?: unknown };
  if (mode !== 'formdata' || !Array.isArray(files)) return false;
  return files.some((file) => {
    const { value, enabled } = (file ?? {}) as { value?: unknown; enabled?: unknown };
    return enabled !== false && value !== undefined && value !== null;
  });
}

/** Whether any field of a form-encoded or multipart body holds a sealed value, in its key or its text. */
function sealedInFormBody(body: unknown): boolean {
  const { mode, fields } = (body ?? {}) as { mode?: unknown; fields?: unknown };
  if ((mode !== 'urlencoded' && mode !== 'formdata') || !Array.isArray(fields)) return false;
  return fields.some((field) => {
    const { key, value, enabled } = (field ?? {}) as {
      key?: unknown;
      value?: unknown;
      enabled?: unknown;
    };
    if (enabled === false) return false;
    return [key, value].some((text) => typeof text === 'string' && sealedIn(text));
  });
}

type HttpStep = { type?: unknown; execute?: (...args: unknown[]) => Promise<unknown> };
type HttpStepContext = { runtime?: { attributes?: unknown } };

/** Whether a sealed value sits in `url` before its path starts: in the scheme, the user info, the host or the port. */
function sealedInAddress(url: string): boolean {
  const at = url.search(/\uE000|ENC:v1\|/);
  if (at === -1) return false;
  const schemeEnd = url.indexOf('://');
  const addressEnd = schemeEnd === -1 ? -1 : url.indexOf('/', schemeEnd + 3);
  return addressEnd === -1 || at < addressEnd;
}

/**
 * What an HTTP step's request needs before the step builds it, when it holds sealed values.
 *
 * The engine writes a sealed value into text between two marks (embeddedSealed.ts). A header
 * cannot carry them, so the step would fail building its request: each header holding a sealed
 * value inside the author's text (`Bearer {{trigger.token}}`) is made one sealed value first (the
 * encryption service joins the text into one ciphertext, which the adapter above sends as a whole
 * value). And a URL whose address holds a sealed value is refused here, with what happened,
 * rather than as the "Invalid URL" the step would give.
 *
 * The HTTP step's `execute` is wrapped once at start-up, as the steps' outputs are
 * (storedRunJson.ts sealStepOutputs). Nothing is opened here.
 */
export function prepareSealedHttpRequests(steps: ReadonlyArray<object>): void {
  for (const step of steps as ReadonlyArray<HttpStep>) {
    const original = step.execute;
    if (step.type !== 'HTTP_REQUEST' || typeof original !== 'function') continue;
    step.execute = async function (this: unknown, ...args: unknown[]): Promise<unknown> {
      const stepConfig = args[0] as
        | {
            url?: unknown;
            headers?: Record<string, unknown>;
            body?: unknown;
            followRedirects?: unknown;
          }
        | undefined;
      // Decided from the step's inputs, not the built request: a multipart body is a stream
      // that cannot be read here, and a form-encoded one hides the value's marks.
      if (sealedInFormBody(stepConfig?.body))
        throw new SealedRequestError(`HTTP_REQUEST: ${FORM_BODY_REFUSAL}`);
      if (workflowTransitRequired() && attachesFiles(stepConfig?.body))
        throw new SealedRequestError(`HTTP_REQUEST: ${FILE_UPLOAD_REFUSAL}`);
      const run = (callArgs: unknown[]): Promise<unknown> =>
        stepRedirects.run({ follow: stepConfig?.followRedirects !== false }, () =>
          (original as (...a: unknown[]) => Promise<unknown>).apply(this, callArgs)
        );
      if (typeof stepConfig?.url === 'string' && sealedInAddress(stepConfig.url)) {
        throw new SealedRequestError(
          "HTTP_REQUEST: the URL's address holds encrypted content. An encrypted value can be in the path or the query, not in the host."
        );
      }
      const marked = Object.entries(stepConfig?.headers ?? {}).filter(
        (entry): entry is [string, string] => holdsEmbeddedSealed(entry[1])
      );
      if (!stepConfig || marked.length === 0) return run(args);
      const workspaceId = attrsOf(
        (args[args.length - 1] as HttpStepContext | undefined)?.runtime?.attributes
      )?.workspaceId;
      if (!workspaceId)
        throw new SealedRequestError(
          "HTTP_REQUEST: a header with encrypted content needs the workflow's workspace"
        );
      const joined = await joinSealedTexts(
        marked.map(([, value]) => value),
        workspaceId
      );
      const joinedHeaders = {
        ...stepConfig.headers,
        ...Object.fromEntries(marked.map(([name], index) => [name, joined[index]])),
      };
      return run([{ ...stepConfig, headers: joinedHeaders }, ...args.slice(1)]);
    };
  }
}

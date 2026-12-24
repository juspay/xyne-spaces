import { useEffect, type MutableRefObject } from 'react';
import {
  ARTIFACT_DATA_PROTOCOL_VERSION,
  isAppArtifactMessage,
  type HostRequestMessage,
} from './artifactData.constants';
import { API_BASE_URL } from '../../../config';
import { refetchClientManifest } from '@xyne/shared';
import { decryptResponseText } from '../../../services/encryptionInterceptors';
import { forgetRules, isStaleManifestReply, SDK_MUTATE_PATH } from './sdkMutationEncryption';
import { encryptSdkRequest } from './sdkRequestEncryption';
import {
  ACTION_GATE_MESSAGE,
  actionsAllowed,
  isReadRequest,
  type ActionGateRef,
} from './artifactActionGate';
import {
  canvasMarkdownAddress,
  createCanvasFromMarkdown,
  isCanvasCreate,
  openCanvasRead,
  writeCanvasMarkdown,
  type BridgeSend,
} from './sdkCanvasBridge';
import type { PreviewClientRef } from './useArtifactDataBridge';

// The backend origin the dashboard's own api client talks to. On localhost that
// is :3001 (there is no /api vite proxy in dev); in prod it's same-origin. /claw
// stays same-origin (it IS proxied in dev). API_BASE_URL ends in '/api'.
const API_ORIGIN = ((): string => {
  try {
    return new URL(API_BASE_URL, window.location.origin).origin;
  } catch {
    return window.location.origin;
  }
})();

interface BridgeArgs {
  previewRef: MutableRefObject<PreviewClientRef | null>;
  /** The saved app's id. Injected into storage requests so an app can only ever
   *  touch its OWN storage — the app never sets (or can spoof) it. */
  appId?: string;
  actionGateRef?: ActionGateRef;
}

/** Storage requests carry appId in their JSON body; the host owns that value. */
const STORAGE_PREFIX = '/claw/api/v1/artifact-app-storage/';

/** The SDK API, whose JSON writes are sent encrypted by their routes' manifest rules. */
const SDK_API_PREFIX = '/api/sdk/v3/';

/** A request header's value, whatever case the app wrote its name in. */
function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(headers).find(k => k.toLowerCase() === name);
  return key === undefined ? undefined : headers[key];
}

/** The only request headers forwarded from the (untrusted) app. Everything else
 *  the app tries to set is dropped; the host sets identity headers itself. Never add
 *  `x-sdk-sso-consent`: the backend takes it as proof that a sign-in approval did not
 *  come from an app (apps/backend/src/api/sdk/auth-sso/auth-sso.controller.ts). */
const FORWARDABLE_HEADERS = ['content-type', 'accept', 'x-route-env'];

/**
 * The ONLY backend paths an app may reach through the proxy. It runs untrusted
 * author code with the viewer's session, so this is an explicit allow-list, not
 * a broad prefix: the SDK's data API (`SDK_API_PREFIX`) and per-app storage
 * (`STORAGE_PREFIX`). Deliberately NOT all of `/api/sdk/` — `/api/sdk/auth/sso` signs in
 * new devices, and would hand the app a session of the viewer's. Nor all of `/claw/`,
 * which would expose every other (and future) claw route to the app. Add a specific path
 * here only after deciding it is safe to run as arbitrary app code. Requests are
 * resolved same-origin below, so an absolute URL to another host can never match.
 */
const ALLOWED_PREFIXES = [
  SDK_API_PREFIX,
  // Disabled (Storage SDK)
  // STORAGE_PREFIX,
];

/**
 * SDK routes an app may never reach, although they are under `/api/sdk/`: transit key
 * registration, the encryption config and server keys, and the client manifest. Run with the
 * viewer's cookie, `transit/register` would replace the transit key kept for the dashboard's own
 * session, and the dashboard (which registers once, at start-up) could no longer decrypt its
 * answers. An app needs none of them: the host decrypts for it. Matched case-insensitively and
 * across repeated slashes, as the backend's router would match them.
 */
const BLOCKED_SDK_PATHS = /^\/api\/sdk\/+v\d+\/+(transit|encryption-manifest)(\/|$)/i;

/**
 * An encoded slash or backslash. A proxy in front of the backend may decode one, so
 * `/api/sdk/v3/..%2fauth` would pass the checks here and arrive as `/api/sdk/auth`.
 * No SDK route takes one.
 */
const ENCODED_SLASH = /%(2f|5c)/i;

/**
 * Runs an app's backend `fetch` calls as the current viewer.
 *
 * A published app is on the bundler origin with no cookies, so it cannot reach
 * the API itself. Its SDK / storage `fetch`es are tunnelled here over
 * postMessage; the dashboard performs the real SAME-ORIGIN fetch — the viewer's
 * httpOnly cookie authenticates it — and posts the response back. Same
 * viewer-session correctness as the data bridge (each person sees only their own
 * rows), and the app never holds a token.
 *
 * URLs are allow-listed to the backend paths above and resolved same-origin, so
 * an app cannot borrow the viewer's session to hit arbitrary endpoints.
 *
 * Lives entirely in the effect — nothing enters React state, or the memoised
 * sandbox would tear down and re-bundle (see useArtifactDataBridge).
 */
export function useArtifactRequestBridge({ previewRef, appId, actionGateRef }: BridgeArgs): void {
  useEffect(() => {
    /** The app's window, resolved at call time — the iframe is replaced on reload. */
    const appWindow = (): Window | null =>
      previewRef.current?.getClient()?.iframe?.contentWindow ?? null;

    /** Streamed requests in flight, so `request-abort` and unmount can stop reading. */
    const streams = new Map<string, AbortController>();

    const post = (message: HostRequestMessage): void => {
      const target = appWindow();
      if (!target) return;
      try {
        target.postMessage(message, '*');
      } catch {
        /* the app's own fetch timeout will fire */
      }
    };

    const reply = (
      requestId: string,
      status: number,
      headers: Record<string, string>,
      body: string,
      error?: string,
    ): void =>
      post({
        source: 'xyne-artifact-host',
        v: ARTIFACT_DATA_PROTOCOL_VERSION,
        type: 'request-result',
        requestId,
        status,
        headers,
        body,
        ...(error ? { error } : {}),
      });

    /** Resolve + validate the requested URL: same-origin only, allow-listed path. */
    const resolveUrl = (raw: string): URL | null => {
      try {
        const url = new URL(raw, window.location.origin);
        if (url.origin !== window.location.origin) return null;
        if (!ALLOWED_PREFIXES.some(prefix => url.pathname.startsWith(prefix))) return null;
        if (ENCODED_SLASH.test(url.pathname)) return null;
        if (
          BLOCKED_SDK_PATHS.test(url.pathname) ||
          BLOCKED_SDK_PATHS.test(decodeURIComponent(url.pathname))
        )
          return null;
        return url;
      } catch {
        return null;
      }
    };

    /**
     * Forward an event stream as it arrives: head, then one chunk per read, then
     * end. Aborting (the app's `request-abort`, or unmount) stops READING only —
     * a Claw run started this way keeps going server-side, exactly as when the
     * dashboard's own chat is closed mid-run.
     */
    const pipe = async (
      requestId: string,
      res: Response,
      controller: AbortController,
    ): Promise<void> => {
      const base = {
        source: 'xyne-artifact-host',
        v: ARTIFACT_DATA_PROTOCOL_VERSION,
        requestId,
      } as const;
      post({
        ...base,
        type: 'request-head',
        status: res.status,
        headers: Object.fromEntries(res.headers.entries()),
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      const onAbort = (): void => void reader.cancel().catch(() => undefined);
      controller.signal.addEventListener('abort', onAbort, { once: true });
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          if (chunk) post({ ...base, type: 'request-chunk', chunk });
        }
        const tail = decoder.decode();
        if (tail) post({ ...base, type: 'request-chunk', chunk: tail });
        post({ ...base, type: 'request-end' });
      } catch (err) {
        post({
          ...base,
          type: 'request-end',
          error: controller.signal.aborted
            ? 'aborted'
            : err instanceof Error
              ? err.message
              : 'Stream failed.',
        });
      } finally {
        controller.signal.removeEventListener('abort', onAbort);
        streams.delete(requestId);
      }
    };

    const run = async (
      requestId: string,
      method: string,
      rawUrl: string,
      headers: Record<string, string> | undefined,
      body: string | undefined,
      stream: boolean,
    ): Promise<void> => {
      const url = resolveUrl(rawUrl);
      if (!url) {
        reply(requestId, 403, {}, '', `Blocked: "${rawUrl}" is not an allowed backend URL.`);
        return;
      }
      if (!isReadRequest(method, url.pathname) && !actionsAllowed(actionGateRef)) {
        reply(requestId, 403, {}, '', ACTION_GATE_MESSAGE);
        return;
      }
      try {
        // Forward only a known-safe subset of the app's request headers — the
        // host owns identity/scoping and must not let untrusted app code set
        // arbitrary headers on an authenticated call. x-workspace-id is set here,
        // derived from the URL's first segment exactly as the api client does, so
        // /api/sdk queries scope to the active workspace.
        const outHeaders: Record<string, string> = {};
        for (const [name, value] of Object.entries(headers ?? {})) {
          if (FORWARDABLE_HEADERS.includes(name.toLowerCase())) outHeaders[name] = value;
        }
        const firstSegment = window.location.pathname.replace(/^\//, '').split('/')[0];
        if (firstSegment && firstSegment !== 'auth' && firstSegment !== 'newWindow') {
          outHeaders['x-workspace-id'] = firstSegment;
        }

        // Storage requests carry appId in their body — the app leaves it blank
        // and we set it to THIS app's id, so an app can only touch its own store.
        let outBody = body;
        if (appId && typeof body === 'string' && body && url.pathname.startsWith(STORAGE_PREFIX)) {
          try {
            outBody = JSON.stringify({ ...(JSON.parse(body) as Record<string, unknown>), appId });
          } catch {
            /* not JSON — forward unchanged */
          }
        }

        // /api → the backend origin (no /api proxy in dev); /claw → same-origin
        // (proxied). credentials:'include' sends the viewer's cookie either way
        // (the api client already relies on CORS for the cross-origin /api case).
        const target = url.pathname.startsWith('/api/')
          ? `${API_ORIGIN}${url.pathname}${url.search}`
          : url.toString();
        // Transparent proxy: forward the raw status/headers/text, including
        // 4xx/5xx, which axios would throw on — fetch is deliberate here.
        // Streaming needs the raw body as it arrives, which axios cannot give.
        const controller = new AbortController();
        if (stream) streams.set(requestId, controller);
        const send = (sendBody: string | undefined): Promise<Response> =>
          // eslint-disable-next-line local-rules/no-fetch-use-axios
          fetch(target, {
            method,
            headers: outHeaders,
            ...(sendBody !== undefined ? { body: sendBody } : {}),
            credentials: 'include',
            // A redirect could lead to a path the checks above refuse. No SDK route redirects.
            redirect: 'error',
            signal: controller.signal,
          });

        // A request the bridge makes itself, as the viewer (a keyed canvas's read before its
        // write): to the backend origin, JSON, with the workspace header.
        const call: BridgeSend = (callMethod, path, callBody) => {
          const callHeaders: Record<string, string> = {};
          if (outHeaders['x-workspace-id'])
            callHeaders['x-workspace-id'] = outHeaders['x-workspace-id'];
          if (callBody !== undefined) callHeaders['content-type'] = 'application/json';
          // eslint-disable-next-line local-rules/no-fetch-use-axios
          return fetch(`${API_ORIGIN}${path}`, {
            method: callMethod,
            headers: callHeaders,
            ...(callBody !== undefined ? { body: callBody } : {}),
            credentials: 'include',
            redirect: 'error',
            signal: controller.signal,
          });
        };

        // SDK writes are sent encrypted for the viewer, as the dashboard's own are: each by
        // the manifest rule of its route (a `/mutate` call by its mutator's), named by
        // `GET /api/sdk/v3/encryption-rules`. A refusal for a stale manifest is sent once more
        // after refetching the manifest and the rules, re-encrypted from the app's plaintext.
        const plainWrite =
          outBody &&
          ['POST', 'PUT', 'PATCH'].includes(method.toUpperCase()) &&
          url.pathname.startsWith(SDK_API_PREFIX) &&
          (url.pathname === SDK_MUTATE_PATH ||
            (headerValue(outHeaders, 'content-type') ?? '').includes('json'))
            ? outBody
            : undefined;
        const encryptWrite = (plain: string): Promise<string> =>
          encryptSdkRequest(method, url.pathname, plain);
        // A keyed canvas's content is read and written sealed under its key, never readable:
        // the bridge opens and seals it for the app (sdkCanvasBridge.ts).
        const canvas = canvasMarkdownAddress(method, url.pathname);
        let res: Response | undefined;
        if (canvas?.write && plainWrite) {
          let markdown: unknown;
          try {
            markdown = (JSON.parse(plainWrite) as { markdown?: unknown }).markdown;
          } catch {
            /* not JSON: sent as it is, for the server to refuse */
          }
          if (typeof markdown === 'string' && markdown) {
            res = await writeCanvasMarkdown(call, canvas.canvasId, markdown);
          }
        } else if (plainWrite && isCanvasCreate(method, url.pathname)) {
          res = await createCanvasFromMarkdown(call, plainWrite);
        }
        if (!res) {
          res = await send(plainWrite ? await encryptWrite(plainWrite) : outBody);
          if (plainWrite && (await isStaleManifestReply(res)) && (await refetchClientManifest())) {
            forgetRules();
            res = await send(await encryptWrite(plainWrite));
          }
        }
        // Only an event stream is piped; anything else (including an error answered
        // as JSON) is one `request-result`, which a streaming app also accepts.
        if (
          stream &&
          res.ok &&
          res.body &&
          (res.headers.get('content-type') ?? '').includes('text/event-stream')
        ) {
          await pipe(requestId, res, controller);
          return;
        }
        streams.delete(requestId);
        const raw = await res.text();
        const responseHeaders = Object.fromEntries(res.headers.entries());
        const decrypted = (responseHeaders['content-type'] ?? '').includes('json')
          ? await decryptResponseText(raw)
          : raw;
        const text =
          canvas && !canvas.write && res.ok ? await openCanvasRead(decrypted) : decrypted;
        if (text !== raw) delete responseHeaders['content-length'];
        reply(requestId, res.status, responseHeaders, text);
      } catch (err) {
        streams.delete(requestId);
        reply(requestId, 0, {}, '', err instanceof Error ? err.message : 'Request failed.');
      }
    };

    const onMessage = (event: MessageEvent): void => {
      if (!isAppArtifactMessage(event.data)) return;
      // Several artifacts can be mounted at once and all post to this window, so
      // only accept messages from *our* iframe.
      const target = appWindow();
      if (!target || event.source !== target) return;
      if (event.data.type === 'request-abort') {
        if (event.data.requestId) streams.get(event.data.requestId)?.abort();
        return;
      }
      if (event.data.type !== 'request') return;

      const { requestId, method, url, headers, body, stream } = event.data;
      if (!requestId || !method || !url) return;
      void run(requestId, method, url, headers, body, stream === true);
    };

    window.addEventListener('message', onMessage);
    return (): void => {
      window.removeEventListener('message', onMessage);
      // The iframe is going away: stop reading its streams (runs continue server-side).
      for (const controller of streams.values()) controller.abort();
      streams.clear();
    };
  }, [previewRef, appId, actionGateRef]);
}

import { unwrapCanvasContentKey, type CanvasContentKeys } from '@xyne/shared/crypto/canvasKeys';
import {
  canvasContentAad,
  isEncryptedBlob,
  openBlob,
  sealBlob,
  type CanvasBlob,
} from '@xyne/shared/crypto/canvasBlob';
import { getEncryptionState, isEncryptionReady } from '../../../machines/encryptionMachine';
import { decryptResponseText } from '../../../services/encryptionInterceptors';
import { encryptSdkMutation, SDK_MUTATE_PATH } from './sdkMutationEncryption';
import { encryptSdkRequest } from './sdkRequestEncryption';

/**
 * Canvases with a content key, for artifact apps. The backend never opens a keyed canvas: its
 * read answers the stored blob and the key sealed for the viewer's transit key
 * (`{ id, title, url, content, canvasContentKey }`), and a write takes the new content sealed
 * under that key (`{ content, baseRev }`). An app has no keys, so the bridge does both for it,
 * as @xyne/spaces-sdk does for its clients: the app reads and writes `markdown` only.
 */

/** A request the bridge makes as the viewer, to an /api path; its answer is relayed or read. */
export type BridgeSend = (method: string, path: string, body?: string) => Promise<Response>;

const MARKDOWN_PATH = /^\/api\/sdk\/v3\/canvases\/([^/]+)\/markdown$/;
const CREATE_PATH = '/api/sdk/v3/canvases/create';
/** A write sealed on a read that another edit overtook is sealed again on a new read, this often at most. */
const WRITE_TRIES = 3;

/** A keyed canvas's read, as the backend answers it for a transit session. */
interface SealedRead {
  id: string;
  content: CanvasBlob & { rev?: number };
  canvasContentKey: string;
  [field: string]: unknown;
}

const isSealedRead = (read: unknown): read is SealedRead =>
  !!read &&
  typeof read === 'object' &&
  typeof (read as SealedRead).id === 'string' &&
  typeof (read as SealedRead).canvasContentKey === 'string' &&
  isEncryptedBlob((read as SealedRead).content);

/** The canvas id when `method` + `pathname` is a canvas's markdown read or write. */
export function canvasMarkdownAddress(
  method: string,
  pathname: string,
): { canvasId: string; write: boolean } | undefined {
  const match = MARKDOWN_PATH.exec(pathname);
  if (!match) return undefined;
  const verb = method.toUpperCase();
  if (verb !== 'GET' && verb !== 'PATCH') return undefined;
  return { canvasId: decodeURIComponent(match[1]!), write: verb === 'PATCH' };
}

/** Whether `method` + `pathname` creates a canvas (`POST /api/sdk/v3/canvases/create`). */
export const isCanvasCreate = (method: string, pathname: string): boolean =>
  method.toUpperCase() === 'POST' && pathname === CREATE_PATH;

/** The keys of a keyed canvas, opened with the viewer's transit key. */
async function canvasKeys(read: SealedRead): Promise<CanvasContentKeys> {
  const { keyring } = getEncryptionState();
  if (!keyring) throw new Error('This canvas is encrypted and the dashboard has no transit key.');
  return unwrapCanvasContentKey(read.canvasContentKey, read.id, keyring);
}

/**
 * A canvas read's answer (decrypted JSON text) for the app: a keyed canvas's blob opened to its
 * `markdown`, with the blob and key left out. Any other answer is returned as it is.
 */
export async function openCanvasRead(text: string): Promise<string> {
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    return text;
  }
  if (!isSealedRead(read)) return text;
  const keys = await canvasKeys(read);
  const opened = JSON.parse(await openBlob(keys, canvasContentAad(read.id), read.content)) as {
    markdown?: unknown;
  };
  const { content: _content, canvasContentKey: _key, ...canvas } = read;
  return JSON.stringify({
    ...canvas,
    markdown: typeof opened.markdown === 'string' ? opened.markdown : '',
  });
}

/** Whether a write was refused because another edit moved the canvas past the read it was sealed on. */
async function isRevConflict(res: Response): Promise<boolean> {
  if (res.ok) return false;
  try {
    const parsed = JSON.parse(await decryptResponseText(await res.clone().text())) as {
      error?: { reason?: unknown };
      code?: unknown;
    };
    return parsed.error?.reason === 'CANVAS_REV_CONFLICT' || parsed.code === 'CANVAS_REV_CONFLICT';
  } catch {
    return false;
  }
}

/**
 * Replaces a keyed canvas's content with `markdown`, sealed under its key on a fresh read (as the
 * SDK's `canvases.updateMarkdown`): `{ v: 1, blocks: null, markdown }`, which the backend applies
 * to the live document. The answer is the write's. Undefined when the canvas has no key: the app's
 * own `{ markdown }` is then sent as it is.
 */
export async function writeCanvasMarkdown(
  send: BridgeSend,
  canvasId: string,
  markdown: string,
): Promise<Response | undefined> {
  if (!isEncryptionReady()) return undefined;
  const path = `/api/sdk/v3/canvases/${encodeURIComponent(canvasId)}/markdown`;
  for (let tries = 1; ; tries++) {
    const readRes = await send('GET', path);
    if (!readRes.ok) return readRes;
    const read: unknown = JSON.parse(await decryptResponseText(await readRes.text()));
    if (!isSealedRead(read)) return undefined;
    const sealed = await sealBlob(
      await canvasKeys(read),
      canvasContentAad(read.id),
      JSON.stringify({ v: 1, blocks: null, markdown }),
    );
    // keyVersion: the canvas key's version, as the SDK seals it.
    const body = JSON.stringify({
      content: { ...sealed, keyVersion: 1 },
      baseRev: read.content.rev ?? 0,
    });
    const res = await send('PATCH', path, await encryptSdkRequest('PATCH', path, body));
    if (tries < WRITE_TRIES && (await isRevConflict(res))) continue;
    return res;
  }
}

/**
 * Creates a canvas from markdown without sending the markdown readable (as the SDK's
 * `canvases.createFromMarkdown`): the canvas is created empty (the backend gives it its key), then
 * the markdown is written sealed. If that write fails, the empty canvas is deleted and the write's
 * answer is the app's. Undefined when the body names no markdown: it is sent as it is.
 */
export async function createCanvasFromMarkdown(
  send: BridgeSend,
  body: string,
): Promise<Response | undefined> {
  if (!isEncryptionReady()) return undefined;
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const { markdown, ...rest } = input ?? {};
  if (typeof markdown !== 'string' || !markdown) return undefined;

  const created = await send(
    'POST',
    CREATE_PATH,
    await encryptSdkRequest('POST', CREATE_PATH, JSON.stringify(rest)),
  );
  if (!created.ok) return created;
  const createdText = await created.text();
  const createdHeaders = new Headers(created.headers);
  const { id } = JSON.parse(await decryptResponseText(createdText)) as { id?: unknown };
  if (typeof id !== 'string')
    return new Response(createdText, { status: created.status, headers: createdHeaders });

  const path = `/api/sdk/v3/canvases/${encodeURIComponent(id)}/markdown`;
  const written =
    (await writeCanvasMarkdown(send, id, markdown)) ??
    (await send(
      'PATCH',
      path,
      await encryptSdkRequest('PATCH', path, JSON.stringify({ markdown })),
    ));
  if (!written.ok) {
    await send(
      'POST',
      SDK_MUTATE_PATH,
      await encryptSdkMutation(JSON.stringify({ op: 'canvases.delete', args: { id } })),
    ).catch(() => undefined);
    return written;
  }
  return new Response(createdText, { status: created.status, headers: createdHeaders });
}

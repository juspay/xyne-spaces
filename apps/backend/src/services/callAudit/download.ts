import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { safeWebhookFetch, SsrfBlockedError } from '@/utils/ssrfGuard';
import { MAX_RECORDING_BYTES, PermanentAuditError, RECORDING_EXTENSIONS, RECORDING_TYPES, type RecordingExtension } from './types';

const TRIES = 3;
const TIMEOUT_MS = 120_000;
const MAX_REDIRECTS = 5;

/** A recording from its link at the phone provider. */
export interface Recording {
  audio: Buffer;
  extension: RecordingExtension;
}

/** The answer at the end of the link's redirects. Each address is checked before it is opened. */
async function open(link: string, signal: AbortSignal): Promise<{ response: Response; url: string }> {
  let url = link;
  for (let redirects = 0; ; redirects++) {
    const response = await safeWebhookFetch(url, { signal });
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location) return { response, url };
    await response.body?.cancel();
    if (redirects === MAX_REDIRECTS) throw new PermanentAuditError('The link of the recording redirects too many times');
    url = new URL(location, url).toString();
  }
}

/** Reads no further than the largest recording that can be checked. */
async function read(response: Response): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_RECORDING_BYTES) throw new PermanentAuditError(`The recording is larger than ${MAX_RECORDING_BYTES / 1024 / 1024} MB`);
    chunks.push(chunk);
  }
  if (size === 0) throw new PermanentAuditError('The recording is empty');
  return Buffer.concat(chunks);
}

/** From the file's name in the link, or from what the provider says it is. */
function extensionOf(urls: string[], contentType: string | null): RecordingExtension {
  const names = urls.map((url) => path.extname(new URL(url).pathname).slice(1).toLowerCase());
  const type = contentType?.split(';')[0]!.trim().toLowerCase().replace('/x-', '/');
  const extension =
    RECORDING_EXTENSIONS.find((one) => names.includes(one)) ?? RECORDING_EXTENSIONS.find((one) => RECORDING_TYPES[one] === type);
  if (!extension) throw new PermanentAuditError('The link of the recording does not lead to a recording');
  return extension;
}

/** Downloads a recording. A provider that is busy or down is asked again; any other failure is final. */
export async function downloadRecording(link: string): Promise<Recording> {
  for (let tried = 1; ; tried++) {
    let problem: string;
    try {
      const { response, url } = await open(link, AbortSignal.timeout(TIMEOUT_MS));
      if (response.ok) return { extension: extensionOf([url, link], response.headers.get('content-type')), audio: await read(response) };
      await response.body?.cancel();
      if (response.status < 500 && response.status !== 429) {
        throw new PermanentAuditError(`The phone provider no longer gives this recording (status ${response.status})`);
      }
      problem = `status ${response.status}`;
    } catch (error) {
      if (error instanceof PermanentAuditError) throw error;
      if (error instanceof SsrfBlockedError) throw new PermanentAuditError('The link of the recording is not allowed');
      if ((error as Error).name === 'TimeoutError') throw new PermanentAuditError('The recording took too long to download');
      problem = 'no answer';
    }
    if (tried === TRIES) throw new PermanentAuditError(`The recording could not be downloaded from the phone provider (${problem})`);
    await sleep(1_000 * tried);
  }
}

// The process files are parsed in (fileParser.ts starts it): a parser that hangs or runs out of memory takes down this
// process only. The answer goes back as the bytes of its JSON, so the transformer never walks a large result.
import { setBrainHashKey } from '@xyne/transform';
import { packExtract } from '@xyne/transform/utils/brain/answer';
import { brainExtract, isBrainExtractProfile } from '@xyne/transform/utils/brain/extract';
import { toText } from '@xyne/transform/utils/brain/source';
import { extractFile, type ProcessingResult } from '@xyne/file-extract';
import type { FileToParse, ParseReply, ParseSetup } from './fileParser.js';

/** A Brain file: an upload is at most 1 MB, a long call's transcript a few. */
const MAX_BRAIN_FILE_BYTES = 5 * 1024 * 1024;
/** `x-extract-profile: text` chunks a file as plain text whatever its type (transcripts, canvases). */
const TEXT_PROFILE = 'text';
/** `x-extract-profile: bytes` answers the whole file as one base64 chunk (a mail's attachment). */
const BYTES_PROFILE = 'bytes';
/** Text kept per file, in characters: several thousand pages. The rest of a longer file is not indexed. */
const MAX_TEXT_CHARS = 10_000_000;

/** The first chunks up to MAX_TEXT_CHARS; the lists that run beside `chunks` are cut with it. */
function withinTextLimit(result: ProcessingResult): ProcessingResult {
  let chars = 0;
  const over = result.chunks.findIndex((chunk) => (chars += chunk.length) > MAX_TEXT_CHARS);
  if (over === -1) return result;
  return {
    ...result,
    chunks: result.chunks.slice(0, over),
    ...(result.chunks_pos ? { chunks_pos: result.chunks_pos.slice(0, over) } : {}),
    ...(result.chunks_map ? { chunks_map: result.chunks_map.slice(0, over) } : {}),
  };
}

async function parse({ bytes, fileName, mimeType, profile }: FileToParse): Promise<unknown> {
  if (profile === BYTES_PROFILE) return { chunks: [Buffer.from(bytes).toString('base64')], processingMethod: BYTES_PROFILE };
  // A Brain file (brain-thing, brain-event, brain-source, brain-task): its index data, all written text in
  // `chunks` for the encryption service to seal, the rest checked (@xyne/transform utils/brain/answer.ts).
  if (isBrainExtractProfile(profile)) {
    if (bytes.length > MAX_BRAIN_FILE_BYTES) throw new Error('the file is too large for a Brain');
    const converted = toText(fileName, bytes);
    if (!converted) throw new Error('not a text or Markdown file');
    return packExtract(profile, brainExtract(profile, fileName, converted.text));
  }
  const options = profile === TEXT_PROFILE ? { fileName, mimeType, profile: TEXT_PROFILE as 'text' } : { fileName, mimeType };
  return withinTextLimit(await extractFile(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), 'extract-file', options));
}

const reply = (message: ParseReply): void => void process.send!(message);

// The first message is the setup, then one file at a time. The Brain's key comes this way, not in env or argv.
process.once('message', ({ brainHashKey }: ParseSetup) => {
  if (brainHashKey) setBrainHashKey(brainHashKey);
  process.on('message', (file: FileToParse) => {
    parse(file).then(
      (result) => reply({ json: Buffer.from(JSON.stringify(result)) }),
      // The name only: a parser's message can quote the file.
      (error: unknown) => reply({ error: error instanceof Error ? error.name : 'unknown' }),
    );
  });
  reply({ ready: true });
});

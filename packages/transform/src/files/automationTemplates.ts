import { FileTransformRejected, type FileTransform } from '../files.js';

/**
 * Automation text templates (`{{path}}` variables in a .txt / .md / .html file): the pure logic the
 * backend (plaintext fallback) and the file transforms below share.
 */

type Token = { kind: 'literal'; text: string } | { kind: 'ref'; path: string };

// Same wire format as @xyne/shared's automations/variable-ref tokenize (shared depends on this
// package, so it cannot be imported here). The length bound keeps a file full of unclosed `{{`
// linear to scan; it leaves room for spaces around a 128-character path.
const TOKEN_REGEX = /\{\{(?:context\.)?([^}]{1,256})\}\}/g;
/**
 * What a variable path may be. The paths go back to the backend as facts, so they must never carry
 * the file's text: anything else between `{{` and `}}` (prose, a long or multi-line run) stays
 * literal text, never a path.
 */
const VARIABLE_PATH = /^[A-Za-z0-9_.[\]-]{1,128}$/;

function tokenizeTemplate(input: string): Token[] {
  const tokens: Token[] = [];
  let lastIndex = 0;
  const regex = new RegExp(TOKEN_REGEX.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    const path = (match[1] as string).trim();
    if (!VARIABLE_PATH.test(path)) continue;
    if (match.index > lastIndex) tokens.push({ kind: 'literal', text: input.slice(lastIndex, match.index) });
    tokens.push({ kind: 'ref', path });
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < input.length) tokens.push({ kind: 'literal', text: input.slice(lastIndex) });
  return tokens;
}

/** The distinct variable paths a template references, in order of first use. */
export function extractTemplatePaths(content: string): string[] {
  return Array.from(
    new Set(tokenizeTemplate(content).flatMap((token) => (token.kind === 'ref' ? [token.path] : []))),
  );
}

/** Whether two path lists hold the same paths (order and repeats aside). */
export function sameTemplatePaths(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((path) => rightSet.has(path));
}

/** Strict UTF-8 decode; null when the bytes are not valid UTF-8 text. */
export function decodeTemplateUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Fills each variable with its string in `values` (a missing one renders as empty). */
export function renderTemplateText(content: string, values: Record<string, string>): string {
  return tokenizeTemplate(content)
    .map((token) =>
      token.kind === 'literal' ? token.text : Object.hasOwn(values, token.path) ? (values[token.path] as string) : '',
    )
    .join('');
}

function stringifyTemplateValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value, null, 2);
  return typeof value === 'string' ? value : String(value);
}

function stringifyTemplateValues(values: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([path, value]) => [path, stringifyTemplateValue(value)]));
}

async function collect(file: AsyncIterable<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of file) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new FileTransformRejected(`template exceeds ${maxBytes} bytes`);
    chunks.push(chunk);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function maxBytesOf(inputs: Record<string, unknown>): number {
  const { maxBytes } = inputs;
  if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes < 0) {
    throw new FileTransformRejected('maxBytes must be a non-negative number');
  }
  return maxBytes;
}

function decodeOrReject(bytes: Uint8Array): string {
  const text = decodeTemplateUtf8(bytes);
  if (text === null) throw new FileTransformRejected('template must contain valid UTF-8 text');
  return text;
}

/** inputs `{ maxBytes }` -> `{ json: { size, templatePaths } }`. */
export const automationTemplatePaths: FileTransform = async (file, inputs) => {
  const bytes = await collect(file, maxBytesOf(inputs));
  const content = decodeOrReject(bytes);
  return { json: { size: bytes.byteLength, templatePaths: extractTemplatePaths(content) } };
};

/**
 * inputs `{ maxBytes, expectedPaths, values }` -> `{ bytes, contentType }`: the rendered text (UTF-8),
 * once the template's variables are the expected ones. `values` maps each path to its value as JSON
 * (opened by the encryption service), printed as the backend did: nothing as empty, an object as
 * indented JSON.
 */
export const automationTemplateRender: FileTransform = async (file, inputs) => {
  const { expectedPaths, values } = inputs;
  if (!Array.isArray(expectedPaths) || !expectedPaths.every((path) => typeof path === 'string')) {
    throw new FileTransformRejected('expectedPaths must be a list of strings');
  }
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new FileTransformRejected('values must be an object');
  }
  const bytes = await collect(file, maxBytesOf(inputs));
  const content = decodeOrReject(bytes);
  if (!sameTemplatePaths(extractTemplatePaths(content), expectedPaths as string[])) {
    throw new FileTransformRejected('template variables changed; reopen and save the file');
  }
  return {
    bytes: new TextEncoder().encode(renderTemplateText(content, stringifyTemplateValues(values as Record<string, unknown>))),
    contentType: 'text/plain; charset=utf-8',
  };
};

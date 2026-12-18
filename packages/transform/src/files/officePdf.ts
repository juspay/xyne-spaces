import { spawn } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';
import pLimit from 'p-limit';
import { FileTransformRejected, type FileTransformAnswer } from '../files.js';

/**
 * Converts an office document (pptx, docx, xlsx, ...) to PDF via LibreOffice's headless CLI.
 * Runs in the transformer (on the plaintext of a client-encrypted upload) and, while file
 * encryption is off, directly in the backend (officeConversionService).
 *
 * `-env:UserInstallation` gives each conversion its own LibreOffice profile directory: soffice
 * locks its profile against concurrent use, so sharing the default one makes concurrent
 * conversions hang or fail.
 */

// Same env names and defaults as the backend's config (SOFFICE_PATH, SOFFICE_MAX_CONCURRENCY).
const SOFFICE_BINARY = process.env.SOFFICE_PATH || 'soffice';
const maxConcurrency = Number.parseInt(process.env.SOFFICE_MAX_CONCURRENCY ?? '', 10);
const SOFFICE_MAX_CONCURRENCY = Number.isInteger(maxConcurrency) && maxConcurrency >= 1 ? maxConcurrency : 3;
const CONVERSION_TIMEOUT_MS = 60_000;

// Each soffice is a real process with a real memory footprint: bound how many run at once.
const conversionLimit = pLimit(SOFFICE_MAX_CONCURRENCY);

const MAX_ZIP_TOTAL_INFLATED_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_ENTRY_INFLATED_BYTES = 10 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2000;

type EntryWithSize = JSZip.JSZipObject & { _data?: { uncompressedSize?: number } };

function assertZipWithinLimits(zip: JSZip, label: string): void {
  let total = 0;
  let count = 0;
  for (const entry of Object.values(zip.files) as EntryWithSize[]) {
    if (entry.dir) continue;
    count += 1;
    if (count > MAX_ZIP_ENTRIES) throw new Error(`${label}: archive has more than ${MAX_ZIP_ENTRIES} entries`);
    const size = entry._data?.uncompressedSize ?? 0;
    if (size > MAX_ZIP_ENTRY_INFLATED_BYTES) {
      throw new Error(`${label}: entry ${entry.name} inflates to ${size} bytes (limit ${MAX_ZIP_ENTRY_INFLATED_BYTES})`);
    }
    total += size;
    if (total > MAX_ZIP_TOTAL_INFLATED_BYTES) throw new Error(`${label}: archive inflates past ${MAX_ZIP_TOTAL_INFLATED_BYTES} bytes`);
  }
}

// Untrusted documents can carry external links (linked images/OLE objects, remote template refs)
// that LibreOffice resolves when it opens a file (SSRF / local file disclosure). Each conversion's
// throwaway profile is seeded so link updates and macros are off before the document is opened.
const HARDENED_PROFILE_REGISTRY = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
 <item oor:path="/org.openoffice.Office.Common/Load"><prop oor:name="UpdateLinksOnLoad" oor:op="fuse"><value>0</value></prop></item>
 <item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
 <item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
</oor:items>
`;

async function seedHardenedProfile(profileDir: string): Promise<void> {
  const userDir = path.join(profileDir, 'user');
  await mkdir(userDir, { recursive: true });
  await writeFile(path.join(userDir, 'registrymodifications.xml'), HARDENED_PROFILE_REGISTRY);
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

const RELS_XML_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  processEntities: { maxTotalExpansions: 10000, maxEntityCount: 1000 },
});
const RELS_XML_BUILDER = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  suppressEmptyNode: true,
});

interface StrippedReference {
  part: string;
  relationshipId: string;
  type: string;
  target: string;
}

/**
 * Neutralizes every External relationship Target in the package's *.rels parts, so no URL or file
 * path is left for any LibreOffice code path to resolve. Non-zip input (legacy binary formats)
 * falls through unchanged; the registry hardening covers that case.
 */
async function stripExternalReferences(buffer: Buffer, originalFilename: string): Promise<Buffer> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    return buffer;
  }
  assertZipWithinLimits(zip, `office conversion ${originalFilename}`);

  let changed = false;
  const stripped: StrippedReference[] = [];

  for (const entry of zip.file(/\.rels$/)) {
    const xml = await entry.async('text');
    let parsed: Record<string, unknown>;
    try {
      parsed = RELS_XML_PARSER.parse(xml);
    } catch {
      continue;
    }

    const relationshipsNode = (parsed?.Relationships as Record<string, unknown>)?.Relationship;
    const relationships = asArray(relationshipsNode as Record<string, string> | Record<string, string>[]);
    if (relationships.length === 0) continue;

    let fileChanged = false;
    for (const rel of relationships) {
      if (rel['@_TargetMode'] === 'External') {
        stripped.push({
          part: entry.name,
          relationshipId: rel['@_Id'] ?? '',
          type: (rel['@_Type'] ?? '').split('/').pop() ?? rel['@_Type'] ?? '',
          target: rel['@_Target'] ?? '',
        });
        rel['@_Target'] = '';
        delete rel['@_TargetMode'];
        fileChanged = true;
      }
    }
    if (!fileChanged) continue;

    (parsed.Relationships as Record<string, unknown>).Relationship = relationships;
    zip.file(entry.name, RELS_XML_BUILDER.build(parsed) as string);
    changed = true;
  }

  if (!changed) return buffer;

  // Part, type and target of each reference; never the document's content.
  console.warn('[OfficeConversion] Stripped external references before conversion', JSON.stringify({ strippedCount: stripped.length, stripped }));

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// soffice picks an import filter from the file's content, not its name, so the format is decided
// here from the bytes and pinned with --infilter (soffice then refuses anything that is not
// really that format).
interface InputFormat {
  ext: string;
  filter: string;
}

const OOXML_FORMATS: Array<{ mainPart: RegExp; format: InputFormat }> = [
  { mainPart: /wordprocessingml\.(document|template)\.main\+xml/, format: { ext: '.docx', filter: 'MS Word 2007 XML' } },
  { mainPart: /presentationml\.(presentation|slideshow|template)\.main\+xml/, format: { ext: '.pptx', filter: 'Impress MS PowerPoint 2007 XML' } },
  { mainPart: /spreadsheetml\.(sheet|template)\.main\+xml/, format: { ext: '.xlsx', filter: 'Calc MS Excel 2007 XML' } },
];

const LEGACY_FORMATS: Record<string, InputFormat> = {
  '.doc': { ext: '.doc', filter: 'MS Word 97' },
  '.ppt': { ext: '.ppt', filter: 'MS PowerPoint 97' },
  '.xls': { ext: '.xls', filter: 'MS Excel 97' },
};
const COMPOUND_FILE_SIGNATURE = Buffer.from('d0cf11e0a1b11ae1', 'hex');

export class OfficeConversionError extends Error {
  constructor(
    message: string,
    public readonly code: 'SOFFICE_NOT_FOUND' | 'TIMEOUT' | 'CONVERSION_FAILED' | 'UNSUPPORTED_FORMAT',
  ) {
    super(message);
    this.name = 'OfficeConversionError';
  }
}

async function resolveInputFormat(buffer: Buffer, originalFilename: string): Promise<InputFormat> {
  if (buffer.subarray(0, COMPOUND_FILE_SIGNATURE.length).equals(COMPOUND_FILE_SIGNATURE)) {
    const legacy = LEGACY_FORMATS[path.extname(originalFilename).toLowerCase()];
    if (legacy) return legacy;
  } else {
    const zip = await JSZip.loadAsync(buffer).catch(() => null);
    if (zip) {
      assertZipWithinLimits(zip, `office conversion ${originalFilename}`);
      const contentTypes = await zip.file('[Content_Types].xml')?.async('text');
      const match = contentTypes && OOXML_FORMATS.find(({ mainPart }) => mainPart.test(contentTypes));
      if (match) return match.format;
    }
  }
  throw new OfficeConversionError('Not a Word, PowerPoint or Excel document', 'UNSUPPORTED_FORMAT');
}

/** The PDF of the office document `buffer` (`originalFilename` only picks a legacy format by extension). */
export async function convertOfficeToPdf(buffer: Buffer, originalFilename: string): Promise<Buffer> {
  // The on-disk extension comes from the detected format, never from the upload name.
  const format = await resolveInputFormat(buffer, originalFilename);

  const workDir = await mkdtemp(path.join(tmpdir(), 'office-convert-'));
  const profileDir = path.join(workDir, 'profile');
  const inputPath = path.join(workDir, `input${format.ext}`);
  const outputPath = path.join(workDir, 'input.pdf');

  try {
    await writeFile(inputPath, await stripExternalReferences(buffer, originalFilename));
    await seedHardenedProfile(profileDir);

    await conversionLimit(
      () =>
        new Promise<void>((resolve, reject) => {
          const args = [
            '--headless',
            '--norestore',
            `-env:UserInstallation=file://${profileDir}`,
            `--infilter=${format.filter}`,
            '--convert-to',
            'pdf',
            '--outdir',
            workDir,
            inputPath,
          ];
          const proc = spawn(SOFFICE_BINARY, args);

          let stderr = '';
          const timer = setTimeout(() => {
            proc.kill('SIGKILL');
            reject(new OfficeConversionError('LibreOffice conversion timed out', 'TIMEOUT'));
          }, CONVERSION_TIMEOUT_MS);

          proc.stderr.on('data', (chunk: Buffer) => {
            stderr += chunk.toString();
          });
          proc.on('error', (err) => {
            clearTimeout(timer);
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
              reject(new OfficeConversionError(`LibreOffice binary not found (looked for "${SOFFICE_BINARY}")`, 'SOFFICE_NOT_FOUND'));
              return;
            }
            reject(new OfficeConversionError(err.message, 'CONVERSION_FAILED'));
          });
          proc.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0) {
              resolve();
              return;
            }
            console.error('[OfficeConversion] soffice exited non-zero', code, stderr.slice(-2000));
            reject(new OfficeConversionError(`LibreOffice exited with code ${code}`, 'CONVERSION_FAILED'));
          });
        }),
    );

    return await readFile(outputPath);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** File transform `officePdf` (inputs `{ filename }`): the office document as a PDF. */
export async function officePdf(file: AsyncIterable<Uint8Array>, inputs: Record<string, unknown>): Promise<FileTransformAnswer> {
  const filename = typeof inputs.filename === 'string' ? inputs.filename : '';
  const chunks: Uint8Array[] = [];
  for await (const chunk of file) chunks.push(chunk);
  try {
    const pdf = await convertOfficeToPdf(Buffer.concat(chunks), filename);
    return { bytes: new Uint8Array(pdf), contentType: 'application/pdf' };
  } catch (error) {
    if (error instanceof OfficeConversionError) {
      throw new FileTransformRejected(`${error.code}: ${error.message}`);
    }
    // A bad archive (zip limits) is the file's fault, not the converter's.
    if (error instanceof Error && /^office conversion /.test(error.message)) {
      throw new FileTransformRejected(`UNSUPPORTED_FORMAT: ${error.message}`);
    }
    throw error;
  }
}

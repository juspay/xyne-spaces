import type { Readable } from 'stream';
import { z } from 'zod';
import { storageService } from '@/services/storage';

// The Xyne Oats app's newest build, as its release job leaves it in file storage: a description at
// `xyne-oats-releases/latest.json` and the disk image it names beside it.

const FOLDER = 'xyne-oats-releases';
const MAX_DESCRIPTION_BYTES = 64 * 1024;

const releaseSchema = z.object({
  /** The disk image's name, in the same folder. */
  file: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.dmg$/),
  version: z.string().min(1).max(50),
  build: z.string().max(50).optional(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  minimumSystemVersion: z.string().max(20).optional(),
  notes: z.array(z.string().max(500)).max(50).optional(),
  builtAt: z.string().max(50).optional(),
});

export type OatsAppRelease = z.output<typeof releaseSchema> & { size: number };

const pathOf = (file: string): string => `${FOLDER}/${file}`;

/** The newest release, or null when none has been published. Throws when its description is not readable. */
export async function latestRelease(): Promise<OatsAppRelease | null> {
  const described = await storageService.headObject(pathOf('latest.json'));
  if (!described) return null;
  if ((described.size ?? 0) > MAX_DESCRIPTION_BYTES) throw new Error('The Xyne Oats release description is too large');
  const raw = await storageService.getFileBuffer(pathOf('latest.json'));
  const release = releaseSchema.parse(JSON.parse(raw.toString('utf8')));
  const image = await storageService.headObject(pathOf(release.file));
  return image?.size ? { ...release, size: image.size } : null;
}

export const releaseStream = async (release: OatsAppRelease): Promise<Readable> =>
  (await storageService.createReadStream(pathOf(release.file))) as Readable;

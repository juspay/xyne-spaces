import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { decodeAudio, MediaTimeoutError } from '@/utils/ffmpeg';
import { PermanentAuditError } from './types';

/** Everything here is 16 kHz, 16-bit audio, which is what the speech detector and the models take. */
export const SAMPLE_RATE = 16_000;
const DECODE_TIMEOUT_MS = 120_000;
const WAV_HEADER_BYTES = 44;

/** Start and end, in seconds. */
export type Region = readonly [number, number];

/** A recording as one channel, or two of the same length. */
export type Channels = readonly Int16Array[];

export const round2 = (seconds: number): number => {
  // Half to even, so a time that sits between two hundredths doesn't always move up.
  const hundredths = seconds * 100;
  const floor = Math.floor(hundredths);
  const rounded = hundredths - floor === 0.5 ? floor + (floor % 2) : Math.round(hundredths);
  return rounded / 100;
};

export const secondsOf = (channels: Channels): number => (channels[0]?.length ?? 0) / SAMPLE_RATE;

/** A recording in any format ffmpeg reads, as a WAV or FLAC file. */
async function converted(audio: Buffer, format: 'wav' | 'flac', maxMinutes: number, mono: boolean): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), 'call-audit-'));
  try {
    const source = path.join(dir, 'recording');
    const file = path.join(dir, `recording.${format}`);
    await writeFile(source, audio);
    // One second more than allowed, to tell a longer recording without reading all of it.
    const options = { sampleRate: SAMPLE_RATE, maxSeconds: maxMinutes * 60 + 1, timeoutMs: DECODE_TIMEOUT_MS, mono };
    await decodeAudio(source, file, format, options).catch((error: unknown) => {
      if (error instanceof MediaTimeoutError || (error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
      throw new PermanentAuditError("The recording can't be read. It may be damaged, or not a recording");
    });
    return await readFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The samples of a recording, with its two channels kept apart. */
export async function decode(audio: Buffer, maxMinutes: number): Promise<Channels> {
  const channels = samplesOf(await converted(audio, 'wav', maxMinutes, false));
  if (secondsOf(channels) === 0) throw new PermanentAuditError('The recording is empty');
  if (secondsOf(channels) > maxMinutes * 60) throw new PermanentAuditError(`The recording is longer than ${maxMinutes} minutes`);
  return channels;
}

/** A recording as a FLAC file, on one track or on its own channels. */
export const flacOf = (audio: Buffer, { oneTrack, maxMinutes }: { oneTrack: boolean; maxMinutes: number }): Promise<Buffer> =>
  converted(audio, 'flac', maxMinutes, oneTrack);

/** Told by how the file starts, as it can have the wrong name: with its tags, or with a first piece of MP3. */
export const isMp3 = (audio: Buffer): boolean => audio.toString('latin1', 0, 3) === 'ID3' || (audio[0] === 0xff && (audio[1]! & 0xe6) === 0xe2);

/** The channels of a WAV file as ffmpeg writes it with `bitexact`: a plain header, then the samples. */
function samplesOf(wav: Buffer): Int16Array[] {
  const count = wav.readUInt16LE(22);
  // Copied, because the samples must start at an even place in memory.
  const samples = new Int16Array(new Uint8Array(wav.subarray(WAV_HEADER_BYTES, wav.length - ((wav.length - WAV_HEADER_BYTES) % (2 * count)))).buffer);
  return Array.from({ length: count }, (_, channel) => {
    const own = new Int16Array(samples.length / count);
    for (let i = 0; i < own.length; i++) own[i] = samples[i * count + channel]!;
    return own;
  });
}

/** Whether the two channels hold different people, and not one call saved as stereo. */
export function isTwoSided([a, b]: Channels): boolean {
  if (!a || !b) return false;
  let sumA = 0;
  let sumB = 0;
  let squaresA = 0;
  let squaresB = 0;
  let products = 0;
  let same = true;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]! / 32768;
    const y = b[i]! / 32768;
    if (same && Math.abs(x - y) > 1e-3 + 1e-5 * Math.abs(y)) same = false;
    sumA += x;
    sumB += y;
    squaresA += x * x;
    squaresB += y * y;
    products += x * y;
  }
  const n = a.length;
  // The same on both sides, or one side that is silent.
  if (same || Math.min(squaresA / n, squaresB / n) < 1e-7) return false;
  const covariance = products - (sumA * sumB) / n;
  const correlation = covariance / Math.sqrt((squaresA - (sumA * sumA) / n) * (squaresB - (sumB * sumB) / n));
  return correlation < 0.9;
}

/** Both channels mixed into one. */
export function mixOf([a, b]: Channels): Int16Array {
  if (!a) return new Int16Array(0);
  return a.map((sample, i) => Math.trunc(Math.fround((b ? (sample + b[i]!) / 65536 : sample / 32768) * 32767)));
}

const sampleAt = (seconds: number): number => Math.max(0, Math.round(seconds * SAMPLE_RATE));

/** A stretch of a channel as a base64 WAV file. */
export function wavOf(samples: Int16Array, start: number, end: number): string {
  const clip = samples.subarray(sampleAt(start), sampleAt(end));
  const header = Buffer.alloc(WAV_HEADER_BYTES);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + clip.byteLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // one channel
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(clip.byteLength, 40);
  return Buffer.concat([header, Buffer.from(clip.buffer, clip.byteOffset, clip.byteLength)]).toString('base64');
}

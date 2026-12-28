import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { SAMPLE_RATE, round2, type Region } from './audio';

/**
 * Where people speak in a channel, found by Silero VAD (MIT licence, assets/silero_vad.onnx), a
 * small voice model that runs on the CPU. A long call is seconds of work, so it runs in a thread of
 * its own. The thread's code is a string for the reason given in services/heicRenditionPool.ts.
 */

const MODEL = path.resolve(process.cwd(), 'assets/silero_vad.onnx');
/** Samples the model scores at a time: 32 ms. */
const PIECE = 512;

// Silero's own defaults (get_speech_timestamps), in seconds.
const STARTS_AT = 0.5;
const ENDS_UNDER = 0.35;
const MIN_SPEECH = 0.25;
const MIN_SILENCE = 0.1;
const PADDING = 0.03;

/**
 * The model carries a memory from piece to piece. After ringing or a long pause it can make the model
 * miss the next person who talks, so it is cleared after 4 seconds without a voice, once the line is
 * silent (about -50 dB): clearing it in the middle of a ring would make the ring sound like a voice.
 */
const FORGET_AFTER = Math.ceil((4 * SAMPLE_RATE) / PIECE);
const SILENT = 0.0032;

const THREAD_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const { InferenceSession, Tensor } = require('onnxruntime-node');
const PIECE = ${PIECE};
const CONTEXT = 64; // samples of the previous piece the model sees again
const MEMORY = [2, 1, 128];

(async () => {
  const { samples } = workerData;
  const model = await InferenceSession.create(workerData.model, { executionProviders: ['cpu'], interOpNumThreads: 1, intraOpNumThreads: 1 });
  const sr = new Tensor('int64', BigInt64Array.from([${SAMPLE_RATE}n]));
  const input = new Float32Array(CONTEXT + PIECE);
  const memory = new Float32Array(MEMORY.reduce((a, b) => a * b));
  const voices = new Float32Array(Math.ceil(samples.length / PIECE));
  let voiceless = 0;
  for (let piece = 0; piece < voices.length; piece++) {
    input.copyWithin(0, PIECE);
    let power = 0;
    for (let i = 0; i < PIECE; i++) {
      const x = (samples[piece * PIECE + i] ?? 0) / 32768;
      input[CONTEXT + i] = x;
      power += x * x;
    }
    const out = await model.run({ input: new Tensor('float32', input, [1, input.length]), state: new Tensor('float32', memory, MEMORY), sr });
    memory.set(out.stateN.data);
    voices[piece] = out.output.data[0];
    voiceless = voices[piece] < ${ENDS_UNDER} ? voiceless + 1 : 0;
    if (voiceless >= ${FORGET_AFTER} && Math.sqrt(power / PIECE) < ${SILENT}) {
      memory.fill(0);
      voiceless = 0;
    }
  }
  parentPort.postMessage(voices);
})();
`;

/** The chance of a voice, 0 to 1, in each piece of a channel. */
async function voicesIn(samples: Int16Array): Promise<Float32Array> {
  // Kept loaded here: Node unloads it with the last thread that uses it, and a thread that loads it at
  // that moment fails ("Module did not self-register").
  await import('onnxruntime-node');
  return new Promise((resolve, reject) => {
    const thread = new Worker(THREAD_SOURCE, { eval: true, workerData: { samples, model: MODEL } });
    thread.once('message', resolve);
    thread.once('error', reject);
    thread.once('exit', (code) => reject(new Error(`The speech detector stopped with code ${code}`)));
  });
}

/** Speech starts when a voice is likely, and ends once it has been unlikely for MIN_SILENCE. */
function regionsOf(voices: Float32Array, seconds: number): Region[] {
  const at = (piece: number): number => (piece * PIECE) / SAMPLE_RATE;
  const regions: Region[] = [];
  let start = -1;
  let quiet = -1;
  const close = (end: number): void => {
    if (at(end) - at(start) >= MIN_SPEECH) regions.push([round2(Math.max(0, at(start) - PADDING)), round2(Math.min(seconds, at(end) + PADDING))]);
    start = -1;
    quiet = -1;
  };
  voices.forEach((voice, piece) => {
    if (voice >= STARTS_AT) {
      if (start < 0) start = piece;
      quiet = -1;
    } else if (start >= 0 && voice < ENDS_UNDER) {
      if (quiet < 0) quiet = piece;
      if (at(piece + 1) - at(quiet) >= MIN_SILENCE) close(quiet);
    }
  });
  if (start >= 0) close(quiet < 0 ? voices.length : quiet);
  return regions;
}

/** Stretches of speech in a channel. */
export const speechIn = async (samples: Int16Array): Promise<Region[]> => regionsOf(await voicesIn(samples), samples.length / SAMPLE_RATE);

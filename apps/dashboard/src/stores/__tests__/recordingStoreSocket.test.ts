import { expect, it, vi } from 'vitest';

const { startSocketRecording, startRecording } = vi.hoisted(() => ({
  startSocketRecording: vi.fn(),
  startRecording: vi.fn(),
}));
vi.mock('../../services/Recording/recordingService', () => ({
  recordingService: { startRecording },
}));
vi.mock('../../services/Recording/socketRecorder', () => ({ startSocketRecording }));
vi.mock('../../services/Recording/frameCrypto', () => ({ deriveFrameKey: vi.fn() }));
vi.mock('../../utils/callKey', () => ({ openCallKey: vi.fn() }));
vi.mock('../../utils/callEncryption', () => ({}));
vi.mock('../../utils/audioPlayer', () => ({ playAudio: vi.fn(), AUDIO_PATHS: {} }));
vi.mock('../../utils/logger', () => ({ logger: { info: vi.fn(), error: vi.fn() }, Event: {} }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { recordingStore } from '../recordingStore';

const caption = (text: string): Uint8Array => new TextEncoder().encode(JSON.stringify({ text }));
const shown = (): string[] => recordingStore.getSnapshot().context.transcripts.map(t => t.text);

/** Starts a recording, and returns what its agent's captions are given to. */
async function record(externalId: string): Promise<(payload: Uint8Array) => void> {
  startRecording.mockResolvedValueOnce({ externalId, streamPath: '/s', encryption: {} });
  const done = Promise.resolve();
  startSocketRecording.mockResolvedValueOnce({ stop: () => ({ received: done, stored: done }) });
  recordingStore.send({ type: 'startRecording' });
  await vi.waitFor(() => expect(recordingStore.getSnapshot().context.externalId).toBe(externalId));
  const [options] = startSocketRecording.mock.lastCall as [{ onCaption: (p: Uint8Array) => void }];
  return options.onCaption;
}

it('keeps the last captions of a stopped recording out of the next one', async () => {
  const first = await record('a');
  first(caption('one'));
  expect(shown()).toEqual(['one']);
  recordingStore.send({ type: 'stopRecording' });
  const second = await record('b');
  first(caption('late'));
  second(caption('two'));
  expect(shown()).toEqual(['two']);
});

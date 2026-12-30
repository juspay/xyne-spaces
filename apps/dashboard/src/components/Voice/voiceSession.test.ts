import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { VoiceHost, VoiceSessionState } from './voiceSession';

const fakes = vi.hoisted(() => ({
  hear: (_text: string): void => undefined,
  follow: (_stream: unknown): void => undefined,
}));

// No page here: hooks run where they are called.
vi.mock('react', () => ({
  useEffect: (effect: () => unknown) => void effect(),
  useRef: (current: unknown) => ({ current }),
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('../../hooks/usePageCoverage', () => ({ useStopWhenCovered: () => undefined }));
vi.mock('../../services/VoiceInput/voiceDebug', () => ({
  voiceDebug: { log: vi.fn(), startTurn: vi.fn(), setStatus: vi.fn() },
}));
vi.mock('../../services/VoiceInput/ttsService', () => ({
  pickVoice: () => undefined,
  ttsService: { voices: () => Promise.resolve({ voices: [], defaultVoiceId: '' }) },
}));
vi.mock('../../services/VoiceInput/voiceCapture', () => ({
  micErrorMessage: () => '',
  startUtterance: () => ({
    ready: Promise.resolve('mic'),
    ended: new Promise<string>(resolve => (fakes.hear = resolve)),
    stop: () => undefined,
    cancel: () => undefined,
  }),
}));
vi.mock('../../services/XyneAI', () => ({
  xyneAIStreamManager: {
    subscribe: (listener: typeof fakes.follow) => {
      fakes.follow = listener;
      return (): void => undefined;
    },
  },
}));
vi.mock('./voiceSettings', () => ({
  getVoiceSettings: () => ({ voiceId: null, micId: null, speakReplies: true }),
  subscribeVoiceSettings: () => () => undefined,
}));

const { useVoiceHost, useVoiceSession, voiceSession } = await import('./voiceSession');

const speak = vi.fn();
const session: () => VoiceSessionState = useVoiceSession;

function useSurface(answer: VoiceHost['answer']): void {
  useVoiceHost(true, {
    submit: () => undefined,
    ownsStream: () => true,
    answer,
    onExit: () => undefined,
  });
}

async function hold(): Promise<void> {
  voiceSession.startRecording();
  await vi.waitFor(() => expect(session().phase).toBe('listening'));
}
async function say(text: string): Promise<void> {
  await hold();
  voiceSession.stopRecording();
  fakes.hear(text);
}
const reply = (content: string, status: string): void =>
  fakes.follow({
    streamId: 's-1',
    startedAt: Date.now(),
    status,
    messages: [{ type: 'bot', content }],
  });

beforeEach(() => {
  speak.mockReset();
  vi.stubGlobal('speechSynthesis', {
    onvoiceschanged: null,
    getVoices: () => [{ name: 'Online', lang: 'en-US', localService: false, default: true }],
    speak,
    cancel: () => undefined,
  });
});
afterEach(() => vi.unstubAllGlobals());

it('tells once per session that answers are not read aloud, and listens again', async () => {
  useSurface(text => Promise.resolve(`You said ${text}.`));

  await say('one');
  await vi.waitFor(() => expect(session().phase).toBe('idle'));
  expect(session()).toMatchObject({ noVoiceNotice: true, liveText: 'You said one.' });

  await hold();
  expect(session().noVoiceNotice).toBe(false);
  voiceSession.stopRecording();
  fakes.hear('two');
  await vi.waitFor(() => expect(session().phase).toBe('idle'));
  expect(session()).toMatchObject({ noVoiceNotice: false, liveText: 'You said two.' });

  // Another surface taking over is a new session.
  useSurface(text => Promise.resolve(`You said ${text}.`));
  await say('three');
  await vi.waitFor(() => expect(session().phase).toBe('idle'));
  expect(session().noVoiceNotice).toBe(true);
  expect(speak).not.toHaveBeenCalled();
});

it('listens again after an Ask AI answer that is not read aloud', async () => {
  useSurface(() => Promise.resolve(null));
  await say('one');
  await vi.waitFor(() => expect(session().phase).toBe('asking'));
  reply('First. Second', 'streaming');
  await vi.waitFor(() => expect(session().noVoiceNotice).toBe(true));
  expect(session().phase).toBe('asking');
  reply('First. Second.', 'completed');
  await vi.waitFor(() => expect(session().phase).toBe('idle'));
  expect(session().turns.at(-1)?.text).toBe('First. Second.');
  await hold();
  expect(session().phase).toBe('listening');
  expect(speak).not.toHaveBeenCalled();
});

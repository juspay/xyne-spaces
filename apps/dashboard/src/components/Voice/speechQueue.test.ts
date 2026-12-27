import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('../../services/clients/apiClient', () => ({ apiInstance: server }));
vi.mock('../../services/clients/queryClient', () => ({
  queryClient: { fetchQuery: (query: { queryFn: () => Promise<unknown> }) => query.queryFn() },
}));
vi.mock('./voiceSettings', () => ({ getVoiceSettings: () => ({ voiceId: null }) }));

const VOICES = { voices: [{ id: 'v-1', name: 'One', description: '' }], defaultVoiceId: 'v-1' };
const serverVoices = (data: unknown): void => {
  server.get.mockResolvedValue({ data: { success: true, data } });
};

type Voice = Pick<SpeechSynthesisVoice, 'name' | 'lang' | 'localService' | 'default'>;
const voice = (name: string, lang: string, rest: Partial<Voice> = {}): Voice => ({
  name,
  lang,
  localService: true,
  default: false,
  ...rest,
});
const ONLINE = voice('Online', 'en-US', { localService: false, default: true });

let spoken: string[];
let spokenWith: (string | undefined)[];
let utterances: number;
let played: string[];
let unspoken: number;
let listed: Voice[];
let synthesis: { onvoiceschanged: (() => void) | null; getVoices: ReturnType<typeof vi.fn> };

class FakeUtterance {
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  voice: Voice | null = null;
  lang = '';
  constructor(readonly text: string) {
    utterances++;
  }
}

class FakeAudio {
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly src: string) {}
  play(): Promise<void> {
    played.push(this.src);
    queueMicrotask(() => this.onended?.());
    return Promise.resolve();
  }
  pause(): void {}
}

// The voice list is kept per page, so every test loads the module anew.
async function newQueue(language = 'en'): Promise<(sentences: string[]) => Promise<void>> {
  vi.resetModules();
  const { createSpeechQueue } = await import('./speechQueue');
  let drained = (): void => undefined;
  const queue = createSpeechQueue({
    language,
    log: () => undefined,
    onSpeaking: () => undefined,
    onNoVoice: () => unspoken++,
    onDrained: () => drained(),
    onBlocked: () => undefined,
  });
  return sentences =>
    new Promise(resolve => {
      drained = resolve;
      queue.enqueue(sentences);
    });
}
const speak = async (sentences: string[], language?: string): Promise<void> =>
  (await newQueue(language))(sentences);

beforeEach(() => {
  spoken = [];
  spokenWith = [];
  utterances = 0;
  played = [];
  unspoken = 0;
  listed = [voice('Built in', 'en-US')];
  server.get.mockReset();
  server.post.mockReset();
  serverVoices({ voices: [], defaultVoiceId: '' });
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  synthesis = {
    onvoiceschanged: null,
    getVoices: vi.fn(() => listed),
  };
  vi.stubGlobal(
    'speechSynthesis',
    Object.assign(synthesis, {
      speak: (utterance: FakeUtterance) => {
        spoken.push(utterance.text);
        spokenWith.push(utterance.voice?.name);
        queueMicrotask(() => utterance.onend?.());
      },
      cancel: () => undefined,
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('createSpeechQueue', () => {
  it('speaks with the browser, and sends no text, when the server has no voice', async () => {
    await speak(['One.', 'Two.']);
    expect(spoken).toEqual(['One.', 'Two.']);
    expect(server.post).not.toHaveBeenCalled();
  });

  it('speaks with the browser, and sends no text, when the list of voices fails to load', async () => {
    server.get.mockRejectedValue(new Error('Network Error'));
    await speak(['One.', 'Two.']);
    expect(spoken).toEqual(['One.', 'Two.']);
    expect(server.post).not.toHaveBeenCalled();
  });

  it('speaks with the browser when the server answers 502', async () => {
    serverVoices(VOICES);
    server.post.mockRejectedValue(new Error('Request failed with status code 502'));
    await speak(['One.', 'Two.']);
    expect(spoken).toEqual(['One.', 'Two.']);
    expect(played).toEqual([]);
  });

  it('plays the server voice when there is one', async () => {
    serverVoices(VOICES);
    server.post.mockResolvedValue({
      data: { success: true, data: { audioBase64: 'QQ==', mimeType: 'audio/mpeg' } },
    });
    await speak(['One.']);
    expect(server.post).toHaveBeenCalledWith('/tts', { text: 'One.', voice: 'v-1' });
    expect(played).toEqual(['data:audio/mpeg;base64,QQ==']);
    expect(spoken).toEqual([]);
  });
});

describe('the browser voice', () => {
  it('is a built-in one, even when an online one is the default', async () => {
    listed = [ONLINE, voice('Built in', 'en-IN')];
    await speak(['One.', 'Two.']);
    expect(spokenWith).toEqual(['Built in', 'Built in']);
  });

  it('is the closest to the language', async () => {
    listed = [
      voice('German', 'de-DE', { default: true }),
      voice('American', 'en_US', { default: true }),
      voice('Indian', 'en-IN'),
    ];
    await speak(['One.'], 'en');
    await speak(['One.'], 'en-IN');
    await speak(['One.'], 'en-GB');
    expect(spokenWith).toEqual(['American', 'Indian', 'American']);
  });

  it.each([
    ['only online voices', [ONLINE]],
    ['no voice for the language', [voice('German', 'de-DE', { default: true })]],
  ])('is left out with %s: no utterance is made', async (_name, voices) => {
    listed = voices;
    await speak(['One.', 'Two.']);
    expect(utterances).toBe(0);
    expect(unspoken).toBe(2);
  });

  it('is found in a list that arrives late', async () => {
    vi.useFakeTimers();
    const say = await newQueue();
    const late = listed;
    listed = [];
    const done = say(['One.']);
    await vi.advanceTimersByTimeAsync(200);
    expect(utterances).toBe(0);
    listed = late;
    synthesis.onvoiceschanged?.();
    await done;
    expect(spokenWith).toEqual(['Built in']);
    // Looked up once and again on the event, not for every sentence.
    await say(['Two.', 'Three.']);
    expect(synthesis.getVoices).toHaveBeenCalledTimes(2);
  });

  it('is given up on once when the list never arrives', async () => {
    vi.useFakeTimers();
    const say = await newQueue();
    listed = [];
    const done = say(['One.', 'Two.']);
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    const before = Date.now();
    await say(['Three.']);
    expect(Date.now()).toBe(before);
    expect(utterances).toBe(0);
    expect(unspoken).toBe(3);
  });
});

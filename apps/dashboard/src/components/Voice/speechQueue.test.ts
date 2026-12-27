import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('../../services/clients/apiClient', () => ({ apiInstance: server }));
vi.mock('../../services/clients/queryClient', () => ({
  queryClient: { fetchQuery: (query: { queryFn: () => Promise<unknown> }) => query.queryFn() },
}));
vi.mock('./voiceSettings', () => ({ getVoiceSettings: () => ({ voiceId: null }) }));

const { createSpeechQueue } = await import('./speechQueue');

const VOICES = { voices: [{ id: 'v-1', name: 'One', description: '' }], defaultVoiceId: 'v-1' };
const voices = (data: unknown): void => {
  server.get.mockResolvedValue({ data: { success: true, data } });
};

let spoken: string[];
let played: string[];

class FakeUtterance {
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly text: string) {}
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

const speak = (sentences: string[]): Promise<void> =>
  new Promise(resolve => {
    createSpeechQueue({
      log: () => undefined,
      onSpeaking: () => undefined,
      onDrained: resolve,
      onBlocked: () => undefined,
    }).enqueue(sentences);
  });

beforeEach(() => {
  spoken = [];
  played = [];
  server.get.mockReset();
  server.post.mockReset();
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  vi.stubGlobal('speechSynthesis', {
    speak: (utterance: FakeUtterance) => {
      spoken.push(utterance.text);
      queueMicrotask(() => utterance.onend?.());
    },
    cancel: () => undefined,
  });
});

describe('createSpeechQueue', () => {
  it('speaks with the browser, and sends no text, when the server has no voice', async () => {
    voices({ voices: [], defaultVoiceId: '' });
    await speak(['One.', 'Two.']);
    expect(spoken).toEqual(['One.', 'Two.']);
    expect(server.post).not.toHaveBeenCalled();
  });

  it('speaks with the browser when the server answers 502', async () => {
    voices(VOICES);
    server.post.mockRejectedValue(new Error('Request failed with status code 502'));
    await speak(['One.', 'Two.']);
    expect(spoken).toEqual(['One.', 'Two.']);
    expect(played).toEqual([]);
  });

  it('plays the server voice when there is one', async () => {
    voices(VOICES);
    server.post.mockResolvedValue({
      data: { success: true, data: { audioBase64: 'QQ==', mimeType: 'audio/mpeg' } },
    });
    await speak(['One.']);
    expect(server.post).toHaveBeenCalledWith('/tts', { text: 'One.', voice: 'v-1' });
    expect(played).toEqual(['data:audio/mpeg;base64,QQ==']);
    expect(spoken).toEqual([]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../clients/apiClient', () => ({
  BASE_URL: 'https://app.example/api',
  tabWorkspaceId: (): string => 'ws-1',
}));
const refreshSessionOnce = vi.hoisted(() => vi.fn());
vi.mock('../../clients/sessionRefresh', () => ({ refreshSessionOnce }));

import { FrameSender, startSocketRecording, streamUrl } from '../socketRecorder';

/** A socket the test opens, answers and drops by hand. */
class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 3;
  }
  /** Connected, and accepted by the backend. */
  open(): void {
    this.readyState = 1;
    this.receive({ type: 'open' });
  }
  receive(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const frame = (seq: number): { seq: number; ts: number; payload: string } => ({
  seq,
  ts: seq * 960,
  payload: 'AQ==',
});
const ofType = (ws: FakeSocket, type: string): Record<string, unknown>[] =>
  ws.sent.filter(m => m.type === type);

describe('streamUrl', () => {
  it('turns the backend path into a socket url on the api host', () => {
    expect(
      streamUrl(
        '/api/calls/recordings/r1/stream',
        'https://api.example/api',
        'https://app.example/',
      ),
    ).toBe('wss://api.example/api/calls/recordings/r1/stream');
    expect(streamUrl('/api/calls/recordings/r1/stream', '/api', 'http://localhost:5173/x')).toBe(
      'ws://localhost:5173/api/calls/recordings/r1/stream',
    );
    expect(streamUrl('/s', '/api', 'http://localhost:5173/x', 'ws 1')).toBe(
      'ws://localhost:5173/s?workspaceId=ws+1',
    );
  });
});

describe('FrameSender', () => {
  const onCaption = vi.fn();
  const onFailure = vi.fn();
  let sender: FrameSender;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.all = [];
    onCaption.mockReset();
    onFailure.mockReset();
    sender = new FrameSender(
      { streamPath: '/s', frameKey: {} as CryptoKey, onCaption, onFailure },
      'wss://x/s',
    );
  });

  afterEach(() => {
    sender.close();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('sends frames in numbered batches and resends the unacknowledged on the next connection', () => {
    const first = FakeSocket.all[0];
    first.open();
    sender.add(frame(1));
    vi.advanceTimersByTime(200);
    sender.add(frame(2));
    vi.advanceTimersByTime(200);
    expect(ofType(first, 'frames')).toEqual([
      { type: 'frames', id: 1, age: 0, frames: [frame(1)] },
      { type: 'frames', id: 2, age: 0, frames: [frame(2)] },
    ]);

    first.receive({ type: 'ack', id: 1 });
    first.drop();
    sender.add(frame(3)); // while away
    vi.advanceTimersByTime(500);
    const second = FakeSocket.all[1];
    second.open();
    expect(ofType(second, 'frames').map(m => m.id)).toEqual([2, 3]);
    // Late, and says so: its captions keep the time it was said.
    expect(ofType(second, 'frames').map(m => m.age)).toEqual([500, 300]);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('resolves stop once the backend says the recording ended', async () => {
    const ws = FakeSocket.all[0];
    ws.open();
    sender.add(frame(1));
    const stopped = sender.stop();
    expect(ws.sent.map(m => m.type)).toEqual(['frames', 'stop']); // the last audio goes first
    sender.add(frame(2));
    vi.advanceTimersByTime(200);
    expect(ofType(ws, 'frames')).toHaveLength(1);
    ws.receive({ type: 'ended' });
    await expect(stopped).resolves.toBeUndefined();
  });

  it('asks again to stop after a reconnect', () => {
    FakeSocket.all[0].open();
    void sender.stop().catch(() => undefined);
    FakeSocket.all[0].drop();
    vi.advanceTimersByTime(500);
    FakeSocket.all[1].open();
    expect(ofType(FakeSocket.all[1], 'stop')).toHaveLength(1);
  });

  it('gives up on a refusal it cannot get past, and on an error from the backend', () => {
    FakeSocket.all[0].open();
    FakeSocket.all[0].drop(1008);
    expect(onFailure).toHaveBeenCalledWith('The recording lost its connection');
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);

    const other = new FrameSender(
      { streamPath: '/s', frameKey: {} as CryptoKey, onCaption, onFailure },
      'wss://x/s',
    );
    FakeSocket.all[1].open();
    FakeSocket.all[1].receive({ type: 'error', code: 'agent_unavailable' });
    expect(onFailure).toHaveBeenLastCalledWith('Transcription is unavailable');
    other.close();
  });

  it('stops trying after the backend would have ended the recording', () => {
    FakeSocket.all[0].open();
    for (let i = 0; i < 12; i++) {
      FakeSocket.all.at(-1)!.drop();
      vi.advanceTimersByTime(8_000);
    }
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('treats an end it did not ask for as a failure', () => {
    FakeSocket.all[0].open();
    FakeSocket.all[0].receive({ type: 'ended' });
    expect(onFailure).toHaveBeenCalledWith('The recording ended');
  });

  it('is open only once the backend accepted the recording', async () => {
    const opened = vi.fn();
    void sender.opened.then(opened);
    FakeSocket.all[0].readyState = 1;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(opened).not.toHaveBeenCalled();
    FakeSocket.all[0].open();
    await vi.advanceTimersByTimeAsync(0);
    expect(opened).toHaveBeenCalled();
  });

  it('fails the start, not the recording, when it is never accepted', async () => {
    FakeSocket.all[0].drop(4404);
    await expect(sender.opened).rejects.toThrow('The recording lost its connection');
    expect(onFailure).not.toHaveBeenCalled();
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('refreshes the session once when refused for it', async () => {
    refreshSessionOnce.mockResolvedValue('ok');
    FakeSocket.all[0].drop(4401);
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1].open();
    await expect(sender.opened).resolves.toBeUndefined();
    expect(refreshSessionOnce).toHaveBeenCalledTimes(1);
  });

  it('replaces a connection that is open but carries nothing', () => {
    FakeSocket.all[0].open();
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(10_000);
      FakeSocket.all[0].receive({ type: 'alive' });
    }
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(26_000);
    expect(FakeSocket.all).toHaveLength(2);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('sends everything before the stop, however much is waiting', () => {
    const ws = FakeSocket.all[0];
    ws.open();
    for (let i = 0; i < 255; i++) sender.add(frame(i));
    void sender.stop().catch(() => undefined);
    expect(ws.sent.at(-1)).toEqual({ type: 'stop' });
    expect(ofType(ws, 'frames').flatMap(m => m.frames as unknown[])).toHaveLength(255);
  });

  it('sends as audio comes, without its timer: a hidden tab runs it once a minute', () => {
    const ws = FakeSocket.all[0];
    ws.open();
    for (let i = 0; i < 3_000; i++) sender.add(frame(i % 65536)); // a minute, no timer run
    expect(ofType(ws, 'frames').flatMap(m => m.frames as unknown[])).toHaveLength(3_000);
  });

  it('says so when a stop comes too late for what was not sent', async () => {
    FakeSocket.all[0].open();
    FakeSocket.all[0].drop();
    sender.add(frame(1));
    const stopped = sender.stop();
    const failed = expect(stopped).rejects.toThrow('The last words did not arrive');
    vi.advanceTimersByTime(500);
    FakeSocket.all[1].drop(4409);
    await failed;
  });

  it('needs no connection once the backend has the stop', async () => {
    FakeSocket.all[0].open();
    sender.add(frame(1));
    const stopped = sender.stop();
    FakeSocket.all[0].receive({ type: 'stopping' });
    FakeSocket.all[0].drop();
    await expect(stopped).resolves.toBeUndefined();
  });

  it('takes a recording that is already over as stopped', async () => {
    FakeSocket.all[0].open();
    const stopped = sender.stop();
    FakeSocket.all[0].drop();
    vi.advanceTimersByTime(500);
    FakeSocket.all[1].drop(4409);
    await expect(stopped).resolves.toBeUndefined();
  });
});

describe('startSocketRecording', () => {
  /** A microphone whose audio the test hands out. */
  class FakeTrack {
    readyState = 'live';
    controller!: ReadableStreamDefaultController<unknown>;
    readonly readable = new ReadableStream<unknown>({
      start: (c): void => {
        this.controller = c;
      },
    });
    stop(): void {
      this.readyState = 'ended';
    }
    hear(sampleRate = 48_000): { close: ReturnType<typeof vi.fn> } {
      const audio = { sampleRate, numberOfChannels: 1, close: vi.fn() };
      this.controller.enqueue(audio);
      return audio;
    }
    unplug(): void {
      this.readyState = 'ended';
      this.controller.close();
    }
  }
  const configure = vi.fn();
  const encode = vi.fn();
  const getUserMedia = vi.fn();
  const onFailure = vi.fn();
  const give = (track: FakeTrack): { getAudioTracks: () => FakeTrack[] } => ({
    getAudioTracks: () => [track],
  });
  const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 5));

  beforeEach(() => {
    vi.clearAllMocks();
    encode.mockReset();
    FakeSocket.all = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal(
      'MediaStreamTrackProcessor',
      class {
        readable: ReadableStream<unknown>;
        constructor({ track }: { track: FakeTrack }) {
          this.readable = track.readable;
        }
      },
    );
    vi.stubGlobal(
      'AudioEncoder',
      class {
        state = 'unconfigured';
        configure(c: unknown): void {
          this.state = 'configured';
          configure(c);
        }
        encode = encode;
        flush = (): Promise<void> => Promise.resolve();
        close(): void {
          this.state = 'closed';
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  async function start(track: FakeTrack): ReturnType<typeof startSocketRecording> {
    getUserMedia.mockResolvedValueOnce(give(track));
    const starting = startSocketRecording({
      streamPath: '/s',
      frameKey: {} as CryptoKey,
      onCaption: vi.fn(),
      onFailure,
    });
    await settle();
    expect(FakeSocket.all[0].url).toContain('workspaceId=ws-1');
    FakeSocket.all[0].open();
    return starting;
  }

  it('goes on with the default microphone when its own is unplugged', async () => {
    const [first, second] = [new FakeTrack(), new FakeTrack()];
    const recording = await start(first);
    getUserMedia.mockResolvedValueOnce(give(second));
    first.unplug();
    await settle();
    second.hear(16_000);
    await settle();
    expect(recording.microphone()).toBe(second);
    expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ sampleRate: 16_000 }));
    expect(onFailure).not.toHaveBeenCalled();
    recording.close();
  });

  it('fails visibly when no microphone is left', async () => {
    const track = new FakeTrack();
    await start(track);
    getUserMedia.mockRejectedValueOnce(new Error('NotFound'));
    track.unplug();
    await settle();
    expect(onFailure).toHaveBeenCalledWith('The microphone was disconnected');
  });

  it('configures again when the format changes, and fails on an encoder error', async () => {
    const track = new FakeTrack();
    await start(track);
    track.hear(48_000);
    track.hear(48_000);
    track.hear(44_100);
    await settle();
    expect(configure).toHaveBeenCalledTimes(2);
    encode.mockImplementationOnce(() => {
      throw new Error('bad frame');
    });
    const audio = track.hear(44_100);
    await settle();
    expect(audio.close).toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledWith('The microphone could not be read: bad frame');
  });

  it('sends the stop before it returns when the page is closing', async () => {
    const recording = await start(new FakeTrack());
    recording.stop(true).stored.catch(() => undefined);
    expect(FakeSocket.all[0].sent.at(-1)).toEqual({ type: 'stop' });
    expect(recording.microphone().readyState).toBe('ended');
    recording.close();
  });

  it('lets the page go once the backend has the stop', async () => {
    const recording = await start(new FakeTrack());
    const { received, stored } = recording.stop();
    stored.catch(() => undefined);
    const gone = vi.fn();
    void received.then(gone);
    await settle();
    expect(FakeSocket.all[0].sent.at(-1)).toEqual({ type: 'stop' });
    expect(gone).not.toHaveBeenCalled();
    FakeSocket.all[0].receive({ type: 'stopping' });
    await settle();
    expect(gone).toHaveBeenCalled();
    FakeSocket.all[0].receive({ type: 'ended' });
    await stored;
  });
});

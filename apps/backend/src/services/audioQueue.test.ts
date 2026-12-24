import { AudioQueue, LivePace } from './audioQueue';

describe('a live socket', () => {
  const socket = { pause: jest.fn(), resume: jest.fn() };
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });
  afterEach(() => jest.useRealTimers());

  it('is read on while its audio comes as it is spoken, with a backlog at the start', () => {
    const pace = new LivePace(socket, 32_000);
    pace.took(Buffer.alloc(100 * 32_000));
    for (let second = 0; second < 600; second += 1) {
      pace.took(Buffer.alloc(32_000));
      jest.advanceTimersByTime(1000);
    }
    expect(socket.pause).not.toHaveBeenCalled();
    pace.stop();
  });

  it('is left unread for as long as it is too far ahead', () => {
    const pace = new LivePace(socket, 32_000);
    pace.took(Buffer.alloc(150 * 32_000));
    expect(socket.pause).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(29_000);
    expect(socket.resume).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(socket.resume).toHaveBeenCalledTimes(1);
  });

  it('cannot be flooded with tiny frames either', () => {
    const pace = new LivePace(socket, 32_000);
    for (let i = 0; i < 30_000; i += 1) pace.took(Buffer.alloc(2));
    expect(socket.pause).toHaveBeenCalledTimes(1);
    pace.stop();
    expect(socket.resume).toHaveBeenCalledTimes(1);
  });
});

it('hands frames on in order, and no empty ones', async () => {
  const audio = new AudioQueue();
  for (const text of ['a', '', 'b']) audio.push(Buffer.from(text));
  audio.end();
  const heard: string[] = [];
  for await (const frame of audio) heard.push(frame.toString());
  expect(heard).toEqual(['a', 'b']);
});

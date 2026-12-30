import { safeWebhookFetch, SsrfBlockedError } from '@/utils/ssrfGuard';
import { downloadRecording } from './download';
import { MAX_RECORDING_BYTES } from './types';

jest.mock('@/utils/ssrfGuard', () => {
  class Blocked extends Error {}
  return { safeWebhookFetch: jest.fn(), SsrfBlockedError: Blocked };
});
jest.mock('node:timers/promises', () => ({ setTimeout: jest.fn().mockResolvedValue(undefined) }));

const fetch = safeWebhookFetch as jest.Mock;
const answer = (status: number, headers: Record<string, string> = {}, body: BodyInit | null = 'sound') => new Response(body, { status, headers });

beforeEach(() => fetch.mockReset());

describe('downloadRecording', () => {
  it('takes the format from the name in the link', async () => {
    fetch.mockResolvedValue(answer(200, { 'content-type': 'application/octet-stream' }));
    await expect(downloadRecording('https://phone.example/a/call.MP3?key=1')).resolves.toEqual({ extension: 'mp3', audio: Buffer.from('sound') });
  });

  it.each([
    ['audio/mpeg', 'mp3'],
    ['audio/x-wav; charset=binary', 'wav'],
    ['audio/flac', 'flac'],
    ['audio/mp4', 'm4a'],
  ])('takes the format from %s when the link has no name', async (type, extension) => {
    fetch.mockResolvedValue(answer(200, { 'content-type': type }));
    await expect(downloadRecording('https://phone.example/recording?id=7')).resolves.toMatchObject({ extension });
  });

  it('refuses a page that is not a recording', async () => {
    fetch.mockResolvedValue(answer(200, { 'content-type': 'text/html' }));
    await expect(downloadRecording('https://phone.example/login')).rejects.toThrow('does not lead to a recording');
  });

  it('follows a redirect, and opens the new address through the same check', async () => {
    fetch.mockResolvedValueOnce(answer(302, { location: '/files/9' }, null)).mockResolvedValueOnce(answer(200));
    await expect(downloadRecording('https://phone.example/call.wav')).resolves.toMatchObject({ extension: 'wav' });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://phone.example/call.wav', 'https://phone.example/files/9']);
  });

  it('gives up on a link that redirects forever', async () => {
    fetch.mockImplementation(async () => answer(302, { location: '/again' }, null));
    await expect(downloadRecording('https://phone.example/call.mp3')).rejects.toThrow('redirects too many times');
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it('refuses an internal address', async () => {
    fetch.mockRejectedValue(new (SsrfBlockedError as unknown as new () => Error)());
    await expect(downloadRecording('http://10.0.0.1/call.mp3')).rejects.toThrow('not allowed');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not ask again for a recording that is gone', async () => {
    fetch.mockResolvedValue(answer(404));
    await expect(downloadRecording('https://phone.example/call.mp3')).rejects.toThrow('no longer gives this recording (status 404)');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('asks again when the provider is down', async () => {
    fetch.mockRejectedValueOnce(new Error('reset')).mockResolvedValueOnce(answer(503)).mockResolvedValueOnce(answer(200));
    await expect(downloadRecording('https://phone.example/call.mp3')).resolves.toMatchObject({ extension: 'mp3' });

    fetch.mockImplementation(async () => answer(503));
    await expect(downloadRecording('https://phone.example/call.mp3')).rejects.toThrow('could not be downloaded from the phone provider (status 503)');
  });

  it('refuses an empty recording, and one that is too large', async () => {
    fetch.mockResolvedValueOnce(answer(200, {}, new Uint8Array(0)));
    await expect(downloadRecording('https://phone.example/call.mp3')).rejects.toThrow('empty');
    fetch.mockResolvedValueOnce(answer(200, {}, new Uint8Array(MAX_RECORDING_BYTES + 1)));
    await expect(downloadRecording('https://phone.example/call.mp3')).rejects.toThrow('larger than 40 MB');
  });
});

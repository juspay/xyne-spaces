import { parseDeepgramMessage } from './oatsDeepgramStream';

const results = (overrides: Record<string, unknown> = {}, words: { speaker?: number }[] = []): string =>
  JSON.stringify({
    type: 'Results',
    is_final: true,
    start: 1.5,
    duration: 2.25,
    channel: { alternatives: [{ transcript: ' hello there ', words }] },
    ...overrides,
  });

describe('parseDeepgramMessage', () => {
  it('reads a final result, with times in milliseconds and the text trimmed', () => {
    expect(parseDeepgramMessage(results())).toEqual({
      isFinal: true,
      text: 'hello there',
      startMs: 1500,
      endMs: 3750,
      speaker: null,
    });
  });

  it('reads an interim result', () => {
    expect(parseDeepgramMessage(results({ is_final: false }))?.isFinal).toBe(false);
  });

  it('names the speaker who said most of the words', () => {
    const words = [{ speaker: 0 }, { speaker: 2 }, { speaker: 2 }, {}];
    expect(parseDeepgramMessage(results({}, words))?.speaker).toBe(2);
  });

  it('ignores empty results, other message types and text that is not JSON', () => {
    expect(parseDeepgramMessage(results({ channel: { alternatives: [{ transcript: '  ' }] } }))).toBeNull();
    expect(parseDeepgramMessage(JSON.stringify({ type: 'Metadata' }))).toBeNull();
    expect(parseDeepgramMessage('not json')).toBeNull();
  });
});

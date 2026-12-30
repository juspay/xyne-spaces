import { parseDiarizedTurns, parseNeurolinkEvent } from './oatsNeurolink';

describe('parseNeurolinkEvent', () => {
  it('reads a final line with its times in milliseconds', () => {
    const raw = JSON.stringify({ type: 'final', utterance: 3, text: ' hello there ', segment: { startTime: 1.5, endTime: 3.75 } });
    expect(parseNeurolinkEvent(raw)).toEqual({
      isFinal: true,
      text: 'hello there',
      startMs: 1500,
      endMs: 3750,
      speaker: null,
      utterance: 3,
    });
  });

  it('reads times named start and end', () => {
    const raw = JSON.stringify({ type: 'final', utterance: 1, text: 'hi', segment: { start: 2, end: 4 } });
    expect(parseNeurolinkEvent(raw)).toMatchObject({ startMs: 2000, endMs: 4000 });
  });

  it('marks corrected text as belonging to its line', () => {
    const raw = JSON.stringify({ type: 'corrected', utterance: 3, raw: 'helo', text: 'Hello.' });
    expect(parseNeurolinkEvent(raw)).toMatchObject({ corrected: true, utterance: 3, text: 'Hello.' });
  });

  it('returns a fatal error, and ignores a recoverable one', () => {
    expect(parseNeurolinkEvent(JSON.stringify({ type: 'error', message: 'engine down', recoverable: false }))).toEqual(
      new Error('engine down'),
    );
    expect(parseNeurolinkEvent(JSON.stringify({ type: 'error', message: 'retrying', recoverable: true }))).toBeNull();
  });

  it('ignores interims, empty lines, unknown events and text that is not JSON', () => {
    expect(parseNeurolinkEvent(JSON.stringify({ type: 'interim', utterance: 1, text: 'hel' }))).toBeNull();
    expect(parseNeurolinkEvent(JSON.stringify({ type: 'final', utterance: 1, text: '  ' }))).toBeNull();
    expect(parseNeurolinkEvent(JSON.stringify({ type: 'silence', seconds: 2 }))).toBeNull();
    expect(parseNeurolinkEvent('not json')).toBeNull();
  });
});

describe('parseDiarizedTurns', () => {
  it('numbers speakers by who spoke first, in time order', () => {
    const body = {
      segments: [
        { start: 5, end: 7, text: 'Second.', speaker: 'SPEAKER_00' },
        { start: 0, end: 4, text: ' First. ', speaker: 'SPEAKER_01' },
        { start: 8, end: 9, text: '', speaker: 'SPEAKER_02' },
        { start: 9, end: 10, text: 'Third.', speaker: 'SPEAKER_01' },
      ],
    };
    expect(parseDiarizedTurns(body)).toEqual([
      { speaker: 'Speaker 1', text: 'First.', start: 0 },
      { speaker: 'Speaker 2', text: 'Second.', start: 5 },
      { speaker: 'Speaker 1', text: 'Third.', start: 9 },
    ]);
  });

  it('reads the wrapped shape with startTime, and no segments as nobody speaking', () => {
    const wrapped = { data: { segments: [{ startTime: 2, endTime: 3, text: 'Hi', speaker: 's1' }] } };
    expect(parseDiarizedTurns(wrapped)).toEqual([{ speaker: 'Speaker 1', text: 'Hi', start: 2 }]);
    expect(parseDiarizedTurns({ text: '' })).toEqual([]);
  });

  it('throws on an answer that is not a transcription', () => {
    expect(() => parseDiarizedTurns({ segments: 'nope' })).toThrow();
  });
});

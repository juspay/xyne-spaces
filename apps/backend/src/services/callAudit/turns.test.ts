jest.mock('./audio', () => ({ round2: (seconds: number) => Math.round(seconds * 100) / 100 }));
jest.mock('./speech', () => ({}));

import type { Region } from './audio';
import { turnsIn } from './turns';

describe('splitting speech into turns', () => {
  it('joins speech over short pauses and splits at long ones', () => {
    const speech: Region[] = [[0, 1], [1.2, 2], [2.2, 3], [4, 5], [5.2, 6]];
    expect(turnsIn(speech)).toEqual([[0, 3], [4, 6]]);
  });

  it('cuts a turn of over 10 seconds at its longest pause', () => {
    const speech: Region[] = [[0, 4], [4.2, 7], [7.25, 12], [12.2, 14]];
    expect(turnsIn(speech)).toEqual([[0, 7], [7.25, 14]]);
  });

  it('leaves out a sound too short to be a turn, and has no turns in a silent channel', () => {
    expect(turnsIn([[1, 1.4], [5, 8]])).toEqual([[5, 8]]);
    expect(turnsIn([])).toEqual([]);
  });
});

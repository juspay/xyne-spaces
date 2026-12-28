const requestClassifierAnswers = jest.fn();
const isEngineConfigured = jest.fn(() => true);
jest.mock('@/services/decision/classifierClient', () => ({ requestClassifierAnswers }));
jest.mock('@/services/decision/targets', () => ({ classifierTarget: (engine: string) => engine, isEngineConfigured }));

import { UnreadableString } from '@xyne/spec';
import { sortRules } from './sortRules';

const rule = { name: 'Was rude', content: UnreadableString.make('The agent is rude.') };
const answers = (transcript: number, audio: number) => ({
  part: { type: 'choice', choice: 'end', probabilities: {} },
  voice: { type: 'choice', choice: 'agent', probabilities: {} },
  transcript: { type: 'noul', noul: transcript },
  audio: { type: 'noul', noul: audio },
});

beforeEach(() => jest.clearAllMocks());

describe('sorting the rules of a book', () => {
  it.each([
    [0.9, 0.1, 'transcript'],
    [0.1, 0.9, 'audio'],
    [0.8, 0.7, 'both'],
    // Neither is likely: the likelier one.
    [0.4, 0.3, 'transcript'],
    [0.2, 0.3, 'audio'],
  ])('with the words at %s and the sound at %s it is checked in: %s', async (transcript, audio, checkedIn) => {
    requestClassifierAnswers.mockResolvedValue(answers(transcript, audio));
    await expect(sortRules([rule], 'w1')).resolves.toEqual([{ ...rule, part: 'end', checkedIn, voice: 'agent' }]);
    expect(requestClassifierAnswers.mock.calls[0]![0]).toMatchObject({ rule_name: 'Was rude', rule: rule.content });
  });

  it('leaves a rule without tags when the model does not answer or is not set up', async () => {
    requestClassifierAnswers.mockResolvedValue(null);
    await expect(sortRules([rule], 'w1')).resolves.toEqual([rule]);
    isEngineConfigured.mockReturnValueOnce(false);
    requestClassifierAnswers.mockClear();
    await expect(sortRules([rule], 'w1')).resolves.toEqual([rule]);
    expect(requestClassifierAnswers).not.toHaveBeenCalled();
  });
});

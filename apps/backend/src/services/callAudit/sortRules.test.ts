const requestClassifierAnswers = jest.fn();
const isEngineConfigured = jest.fn(() => true);
jest.mock('@/services/decision/classifierClient', () => ({ requestClassifierAnswers }));
jest.mock('@/services/decision/targets', () => ({ classifierTarget: (engine: string) => engine, isEngineConfigured }));

import { UnreadableString } from '@xyne/spec';
import { sortRules } from './sortRules';

const rule = { name: 'Was rude', content: UnreadableString.make('The agent is rude.') };

beforeEach(() => jest.clearAllMocks());

describe('sorting the rules of a book', () => {
  it('gives a rule the part of the call that the model picks for it', async () => {
    requestClassifierAnswers.mockResolvedValue({ part: { type: 'choice', choice: 'end', probabilities: {} } });
    await expect(sortRules([rule], 'w1')).resolves.toEqual([{ ...rule, part: 'end' }]);
    expect(requestClassifierAnswers.mock.calls[0]![0]).toMatchObject({ rule_name: 'Was rude', rule: rule.content });
  });

  it('leaves a rule without a part when the model does not answer or is not set up', async () => {
    requestClassifierAnswers.mockResolvedValue(null);
    await expect(sortRules([rule], 'w1')).resolves.toEqual([rule]);
    isEngineConfigured.mockReturnValueOnce(false);
    requestClassifierAnswers.mockClear();
    await expect(sortRules([rule], 'w1')).resolves.toEqual([rule]);
    expect(requestClassifierAnswers).not.toHaveBeenCalled();
  });
});

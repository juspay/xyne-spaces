import { describe, expect, it } from 'vitest';
import { getAskAIErrorInfo } from './askAIErrorMapping';

describe('getAskAIErrorInfo', () => {
  it('offers no retry for a finished run whose answer could not be sent', () => {
    const text =
      "I finished this, but my answer could not be sent. I won't run it again, so nothing is done twice.";
    const info = getAskAIErrorInfo(text);
    expect(info).toMatchObject({ code: 'ANSWER_NOT_SENT', message: text, retryable: false });
    expect(info.helpText).toBeUndefined();
  });
});

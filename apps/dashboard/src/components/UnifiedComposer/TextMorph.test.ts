import { describe, expect, it } from 'vitest';
import { morphTokens } from './TextMorph';

describe('morphTokens', () => {
  it('splits a single word into letters and numbers repeated ones by position', () => {
    expect(morphTokens('test')).toEqual([
      { id: 't', text: 't' },
      { id: 'e', text: 'e' },
      { id: 's', text: 's' },
      { id: 't-3', text: 't' },
    ]);
  });

  it('keeps shared letters on the same id so they move instead of fading', () => {
    const agent = morphTokens('Agent').map(t => t.id);
    const aryan = morphTokens('Aryan').map(t => t.id);
    expect(agent.filter(id => aryan.includes(id))).toEqual(['A', 'n']);
  });

  it('splits several words into words and spaces', () => {
    expect(morphTokens('Repo Reviewer')).toEqual([
      { id: 'Repo', text: 'Repo' },
      { id: 'space-1', text: ' ' },
      { id: 'Reviewer', text: 'Reviewer' },
    ]);
  });
});

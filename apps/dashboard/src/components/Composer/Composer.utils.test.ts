import { describe, expect, it } from 'vitest';
import { findTrigger } from './Composer.utils';

describe('findTrigger', () => {
  it('reads a project path after "@", slashes and dots included', () => {
    expect(findTrigger('look at @src/components/App.tsx')).toEqual({
      char: '@',
      query: 'src/components/App.tsx',
      offset: 8,
    });
    expect(findTrigger('@')).toEqual({ char: '@', query: '', offset: 0 });
    expect(findTrigger('(@pack')).toEqual({ char: '@', query: 'pack', offset: 1 });
  });

  it('ends the "@" query at a space and ignores an "@" inside a word', () => {
    expect(findTrigger('@package.json ')).toBeNull();
    expect(findTrigger('mail me at aryan@example.com')).toBeNull();
  });

  it('keeps "/" and "#" queries free of slashes', () => {
    expect(findTrigger('/rev')).toEqual({ char: '/', query: 'rev', offset: 0 });
    expect(findTrigger('#gen')).toEqual({ char: '#', query: 'gen', offset: 0 });
    expect(findTrigger('/usr/bin')).toBeNull();
  });
});

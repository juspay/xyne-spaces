import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { rankMessageResults, suggestPeople } from '@/src/features/new-message/model/message-people';

const person = (id: string, name: string) => ({ id, name });
const ids = (people: readonly { id: string }[]) => people.map(p => p.id);

describe('suggestPeople', () => {
  const people = [
    person('me', 'Me'),
    person('d', 'dana'),
    person('a', 'Alice'),
    person('c', 'Carol'),
    person('b', 'Bob'),
  ];

  it('puts the people you message first, most recent first, then the rest A to Z', () => {
    assert.deepEqual(ids(suggestPeople(people, ['c', 'a'], 'me')), ['c', 'a', 'b', 'd']);
  });

  it('stops at the limit, recent people first', () => {
    assert.deepEqual(ids(suggestPeople(people, ['c', 'a'], 'me', 3)), ['c', 'a', 'b']);
    assert.deepEqual(ids(suggestPeople(people, ['c', 'a', 'b'], 'me', 2)), ['c', 'a']);
  });

  it('leaves out you, and anyone it does not know or has already placed', () => {
    assert.deepEqual(ids(suggestPeople(people, ['me', 'gone', 'a', 'a'], 'me')), [
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  it('offers fifty by default', () => {
    const many = Array.from({ length: 80 }, (_, i) =>
      person(`p${i}`, `P ${String(i).padStart(2, '0')}`),
    );
    assert.equal(suggestPeople(many, [], undefined).length, 50);
  });
});

describe('rankMessageResults', () => {
  it('lifts the people you message, keeping the search order otherwise', () => {
    const results = [person('x', 'X'), person('y', 'Y'), person('z', 'Z'), person('me', 'Me')];
    assert.deepEqual(ids(rankMessageResults(results, ['z', 'y'], 'me')), ['z', 'y', 'x']);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { browsePeople, searchPeople } from '@/src/features/people-picker/model/people';

describe('people', () => {
  const people = [
    { id: 'me', name: 'Me' },
    { id: 'c', name: 'charlie' },
    { id: 'a', name: 'Alice' },
    { id: 'b', name: 'Bob' },
  ];

  it('lists everyone but you from A to Z, ignoring case', () => {
    assert.deepEqual(
      browsePeople(people, 'me').map(person => person.id),
      ['a', 'b', 'c'],
    );
  });

  it('does not reorder the list it was given', () => {
    browsePeople(people, 'me');
    assert.deepEqual(
      people.map(person => person.id),
      ['me', 'c', 'a', 'b'],
    );
  });

  it('keeps the search ranking and leaves you out', () => {
    assert.deepEqual(
      searchPeople([people[3]!, people[0]!, people[2]!], 'me').map(person => person.id),
      ['b', 'a'],
    );
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  channelHandle,
  effectiveVisibility,
  isUsableHandle,
  normalizeTag,
} from '@/src/features/create-channel/model/channel-fields';
import { browsePeople, searchPeople } from '@/src/features/create-channel/model/people';

describe('channelHandle', () => {
  it('turns a typed name into a handle', () => {
    assert.equal(channelHandle('Design review'), 'design-review');
  });

  it('drops what a handle cannot hold', () => {
    assert.equal(channelHandle('Q3 launch! 🚀'), 'q3-launch');
  });

  it('leaves no dangling or doubled hyphens', () => {
    assert.equal(channelHandle('  design  -  review  '), 'design-review');
    assert.equal(channelHandle('design review '), 'design-review');
  });

  it('keeps underscores, which the server allows', () => {
    assert.equal(channelHandle('team_alpha'), 'team_alpha');
  });

  it('caps the length at the server limit', () => {
    assert.equal(channelHandle('a'.repeat(120)).length, 80);
  });

  it('is empty for a name with nothing usable in it', () => {
    assert.equal(channelHandle('🚀🚀'), '');
    assert.equal(isUsableHandle(''), false);
    assert.equal(isUsableHandle('a'), false);
    assert.equal(isUsableHandle('ab'), true);
  });
});

describe('effectiveVisibility', () => {
  it('is private when people were picked and nothing was chosen', () => {
    assert.equal(effectiveVisibility(null, 3), 'PRIVATE');
  });

  it('is public with nobody picked and nothing chosen', () => {
    assert.equal(effectiveVisibility(null, 0), 'PUBLIC');
  });

  it('follows an explicit choice either way', () => {
    assert.equal(effectiveVisibility('PUBLIC', 3), 'PUBLIC');
    assert.equal(effectiveVisibility('PRIVATE', 0), 'PRIVATE');
  });
});

describe('normalizeTag', () => {
  it('trims and lower-cases', () => {
    assert.equal(normalizeTag('  Backend '), 'backend');
    assert.equal(normalizeTag('   '), '');
  });
});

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

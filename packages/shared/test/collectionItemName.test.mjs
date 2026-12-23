import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectionItemName } from '../dist/utils/collectionItemName.js';

const id = `p_${'0a'.repeat(10)}.md`;

test('a Brain page is shown by its own name, which its file name does not say', () => {
  assert.equal(collectionItemName({ name: id, attachment: { originalFilename: 'asha-k' } }), 'asha-k.md');
});

test('until its name can be read, the file name stands', () => {
  for (const attachment of [undefined, null, { originalFilename: null }, { originalFilename: id }, { originalFilename: 'ENC:v1|tk-1|x' }]) {
    assert.equal(collectionItemName({ name: id, attachment }), id);
  }
});

test('any other file has its own name, whatever its attachment is called', () => {
  assert.equal(collectionItemName({ name: 'Renamed.pdf', attachment: { originalFilename: 'upload.pdf' } }), 'Renamed.pdf');
});

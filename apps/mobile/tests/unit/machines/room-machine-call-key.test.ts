import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const SOURCE = readFileSync(join(__dirname, '../../../src/machines/roomMachine.ts'), 'utf8');

function action(name: string): string {
  return (
    SOURCE.match(new RegExp(`\\n    ${name}: assign\\(\\{[\\s\\S]*?\\n    \\}\\),`))?.[0] ?? ''
  );
}

describe('room machine call key', () => {
  it('drops the media key when the call ends', () => {
    assert.match(action('clearContext'), /\n\s+encryption: \(\) => null,/);
  });

  it('never carries the previous call key into a new connection', () => {
    const store = action('storeConnectionParams');
    assert.match(store, /encryption:/);
    assert.doesNotMatch(store, /context\.encryption/);
  });
});

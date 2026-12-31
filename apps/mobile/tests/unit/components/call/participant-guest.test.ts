import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { isGuestParticipantMetadata } from '@/src/components/call/participantGuest';

describe('isGuestParticipantMetadata', () => {
  it('marks a guest by the server-set metadata', () => {
    assert.equal(isGuestParticipantMetadata('{"isExternal":true}'), true);
  });

  it('does not mark teammates, the agent or bad metadata', () => {
    for (const metadata of [
      undefined,
      null,
      '',
      '{}',
      '{"isExternal":"true"}',
      'not json',
      'true',
    ]) {
      assert.equal(isGuestParticipantMetadata(metadata), false, String(metadata));
    }
  });

  it('labels guests on every tile kind and in the fallback participants list', () => {
    const view = readFileSync(
      resolve(process.cwd(), 'src/components/call/ParticipantTile/ParticipantTileView.tsx'),
      'utf8',
    );
    assert.match(view, /isGuest \? `\$\{name\} · External` : name/);
    assert.match(view, /isMicMuted \|\| connection !== 'good' \|\| isGuest/);
    const drawer = readFileSync(
      resolve(process.cwd(), 'src/components/call/ParticipantsDrawer/index.tsx'),
      'utf8',
    );
    assert.match(drawer, /isGuestParticipantMetadata\(p\.metadata\)/);
  });
});

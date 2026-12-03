import test from 'node:test';
import assert from 'node:assert/strict';

// The built output, as the backend resolves it (`pnpm --filter @xyne/shared test` builds first).
import { transcriptionAgent } from '../dist/internal-api/transcription-agent/index.js';

// The backend sends only the fields a route's contract lists. The agent's session answer must
// keep `storageKey`, or the agent would get no transcript key and store the transcript in clear.
test('the agent session answer keeps the transcript storage key', () => {
  const storageKey = { wrappedKey: 'ENC:v1|sk|w', grant: 'g', keyVersion: 3 };
  for (const answer of [
    { success: true, encrypted: true, encryptedKey: 'ENC:v1|tk-1|abc', storageKey },
    { success: true, encrypted: false, storageKey },
  ]) {
    assert.deepEqual(transcriptionAgent.session.response.parse(answer), answer);
  }
});

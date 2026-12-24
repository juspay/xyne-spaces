import test from 'node:test';
import assert from 'node:assert/strict';

import { AGENT_THREADS_RECENT_DAYS, agentThreadsSince } from '../dist/zero/agentThreads.js';

const DAY = 24 * 60 * 60 * 1000;

test('cuts off at the start of the day, the recent window back', () => {
  const now = Date.UTC(2026, 11, 22, 15, 30);
  assert.equal(agentThreadsSince(now), Date.UTC(2026, 11, 22) - AGENT_THREADS_RECENT_DAYS * DAY);
});

test('gives the same cut-off all day, so the query stays the same', () => {
  assert.equal(
    agentThreadsSince(Date.UTC(2026, 11, 22, 0, 0, 1)),
    agentThreadsSince(Date.UTC(2026, 11, 22, 23, 59, 59)),
  );
});

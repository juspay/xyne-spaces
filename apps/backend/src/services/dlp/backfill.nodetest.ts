// The DLP backfill's run record and its walk over the tables (the parts with no queue or database).
// Run: npx tsx --env-file=.env.local --test --test-force-exit <this file>
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { afterPage, DlpBackfillError, isLiveRun, newRun, type DlpBackfillRun } from './backfill';
import { DLP_ENTITY_TYPES } from './types';

const NOW = new Date('2026-12-21T00:00:00.000Z');
const request = { dryRun: true, restart: false };

describe('dlp backfill run', () => {
  it('a new run covers every entity type, everything up to now, and starts at the first table', () => {
    const run = newRun(request, 'usr_1', NOW);
    assert.equal(run.state, 'running');
    assert.deepEqual(run.entityTypes, [...DLP_ENTITY_TYPES]);
    assert.equal(run.current, DLP_ENTITY_TYPES[0]);
    assert.equal(run.after, null);
    assert.equal(run.from, new Date(0).toISOString());
    assert.equal(run.to, NOW.toISOString());
    assert.equal(run.rescanBefore, null);
    assert.deepEqual(run.picked, Object.fromEntries(DLP_ENTITY_TYPES.map(type => [type, 0])));
    assert.equal(run.startedBy, 'usr_1');
  });

  it('one entity type, a range and a rescan time are kept; a backwards range is refused', () => {
    const run = newRun({ ...request, dryRun: false, entityType: 'form_value', from: '2026-01-01T00:00:00Z', to: '2026-06-01T00:00:00Z', rescanBefore: '2026-12-01T10:00:00Z' }, 'usr_1', NOW);
    assert.deepEqual(run.entityTypes, ['form_value']);
    assert.equal(run.dryRun, false);
    assert.equal(run.rescanBefore, '2026-12-01T10:00:00.000Z');
    assert.throws(() => newRun({ ...request, from: '2027-01-01T00:00:00Z' }, 'usr_1', NOW), DlpBackfillError);
  });

  it('a page with a cursor stays on the table; without one it moves to the next table, then ends', () => {
    let run: DlpBackfillRun = newRun({ ...request, entityType: undefined }, 'usr_1', NOW);
    run = { ...run, entityTypes: ['message', 'ticket'], current: 'message', picked: { message: 0, ticket: 0 } };
    const cursor = { createdAt: '2026-02-01T00:00:00.000Z', id: 'm_1000' };

    run = afterPage(run, 700, cursor);
    assert.deepEqual([run.current, run.after, run.picked.message, run.state], ['message', cursor, 700, 'running']);
    run = afterPage(run, 12, null);
    assert.deepEqual([run.current, run.after, run.picked.message, run.state], ['ticket', null, 712, 'running']);
    run = afterPage(run, 5, null);
    assert.deepEqual([run.current, run.picked.ticket, run.state], [null, 5, 'done']);
  });

  it('a run counts as going only while it is running and still making progress', () => {
    const run = newRun(request, 'usr_1', NOW);
    assert.equal(isLiveRun(run, NOW.getTime() + 60_000), true);
    assert.equal(isLiveRun(run, NOW.getTime() + 20 * 60_000), false, 'no progress for 20 minutes: a new run may start');
    assert.equal(isLiveRun({ ...run, state: 'done' }, NOW.getTime()), false);
    assert.equal(isLiveRun(null), false);
  });
});

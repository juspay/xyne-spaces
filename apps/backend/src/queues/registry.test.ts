import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

jest.mock('@/config/env', () => ({
  config: {
    vespa: {
      queueNames: 'vespa-ingestion,vespa-files',
      fileQueueName: 'vespa-files',
      workerQueueName: 'vespa-ingestion',
      backfillQueueNames: 'vespa-backfill-normal, vespa-backfill-file',
      backfillFileQueueName: 'vespa-backfill-file',
    },
  },
}));

import { QUEUES, queueDefOf } from './registry';
import { formatParent, parseParent, type Parent } from '@/services/scopeParent';

const SRC = join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '__tests__' ? [] : sourceFiles(path);
    return /\.ts$/.test(entry.name) && !/\.(test|spec)\.ts$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}

/** Every queue name passed to `new Bull(...)` in src: a string literal, or a constant set to one in the same file. */
function bullQueueNames(): Array<{ file: string; name: string }> {
  const found: Array<{ file: string; name: string }> = [];
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, 'utf8');
    if (!text.includes('new Bull')) continue;
    const code = text
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*)/.test(line))
      .join('\n');
    const constants = new Map([...code.matchAll(/const\s+([A-Z_][A-Z0-9_]*)\s*=\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));
    for (const m of code.matchAll(/new Bull(?:<[^>]*>)?\(\s*(?:'([^']+)'|([A-Z_][A-Z0-9_]*)\b)/g)) {
      const name = m[1] ?? constants.get(m[2]);
      if (name) found.push({ file: file.slice(SRC.length + 1), name });
    }
  }
  return found;
}

describe('queue registry', () => {
  it('lists every queue named in a new Bull(...) in src', () => {
    const names = bullQueueNames();
    // The scan itself still finds the queues (guards against a regex that matches nothing).
    expect(names.length).toBeGreaterThan(50);
    const missing = names.filter(({ name }) => queueDefOf(name) === undefined);
    expect(missing).toEqual([]);
  });

  it('lists the configured Vespa queues', () => {
    for (const name of ['vespa-ingestion', 'vespa-files', 'vespa-backfill-normal', 'vespa-backfill-file']) {
      expect(queueDefOf(name)).toMatchObject({ token: 'perParent' });
    }
  });

  it('defines each queue once', () => {
    const names = QUEUES.map((def) => def.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('reads the parent from the job data, and refuses data without it', () => {
    const def = queueDefOf('transcript-ready');
    if (def?.token !== 'perParent') throw new Error('transcript-ready should be perParent');
    expect(def.parentOf({ callId: 'c1', hasTranscript: true })).toEqual({ kind: 'call', id: 'c1' });
    expect(() => def.parentOf({})).toThrow(/callId/);
  });

  it("names a call by its room name (externalId), not its row id", () => {
    for (const name of ['call-timeout-queue', 'scheduled-call-reminders', 'call-calendar-push']) {
      const def = queueDefOf(name);
      if (def?.token !== 'perParent') throw new Error(`${name} should be perParent`);
      expect(def.parentOf({ callId: 'clx-row', callExternalId: 'room-1' })).toEqual({ kind: 'call', id: 'room-1' });
      expect(() => def.parentOf({ callId: 'clx-row' })).toThrow(/callExternalId/);
    }
  });

  it('picks the parent by job type where a queue carries several', () => {
    const episode = queueDefOf('proactive-episode');
    const fetch = queueDefOf('email-fetch');
    if (episode?.token !== 'perParent' || fetch?.token !== 'perParent') throw new Error('expected perParent queues');
    expect(episode.parentOf({ type: 'message', messageId: 'm1' })).toEqual({ kind: 'message', id: 'm1' });
    expect(episode.parentOf({ type: 'deadline', channelId: 'ch1', episodeId: 'e1' })).toEqual({ kind: 'channel', id: 'ch1' });
    expect(episode.parentOf({ type: 'draftTimeout', episodeId: 'e1' })).toEqual({ kind: 'proactivityEpisode', id: 'e1' });
    expect(fetch.parentOf({ sourceId: 's1', channelId: 'ch1' })).toEqual({ kind: 'source', id: 's1' });
    expect(fetch.parentOf({ sourceIds: ['s1'], channelId: 'ch1' })).toEqual({ kind: 'channel', id: 'ch1' });
  });

  it("names each sweep's per-row job by its row, and keeps the ticks tokenless", () => {
    const expected: Array<[string, Record<string, unknown>, Parent]> = [
      ['meet-bot-call', { action: 'auto-join', callId: 'room-1', workspaceId: 'ws1' }, { kind: 'call', id: 'room-1' }],
      ['meet-transcript-call', { action: 'save', callId: 'room-2', workspaceId: 'ws1' }, { kind: 'call', id: 'room-2' }],
      ['personalization-sync-user', { userId: 'u1', workspaceId: 'ws1' }, { kind: 'user', id: 'u1' }],
      ['gmail-poll-mailbox', { sourceId: 's1', workspaceId: 'ws1' }, { kind: 'source', id: 's1' }],
    ];
    for (const [name, data, parent] of expected) {
      const def = queueDefOf(name);
      if (def?.token !== 'perParent') throw new Error(`${name} should be perParent`);
      expect(def.parentOf(data)).toEqual(parent);
    }
    for (const name of ['meet-bot', 'meet-transcript', 'personalization-sync', 'gmail-poll']) {
      expect(queueDefOf(name)).toMatchObject({ token: 'none' });
    }
  });

  it('gives every tokenless queue a reason', () => {
    for (const def of QUEUES) {
      if (def.token === 'none') expect(def.reason).toBeTruthy();
    }
    expect(queueDefOf('gmail-poll')).toEqual({ name: 'gmail-poll', token: 'none', reason: 'external-poll' });
    expect(queueDefOf('no-such-queue')).toBeUndefined();
  });
});

describe('scope parents', () => {
  it('formats and parses back', () => {
    const parents: Parent[] = [
      { kind: 'call', id: 'clx1' },
      { kind: 'workflowRun', id: 'run-1' },
      { kind: 'workspace', id: 'ws1' },
      { kind: 'org', id: 'o1' },
      { kind: 'message', id: 'a:b' },
    ];
    for (const p of parents) expect(parseParent(formatParent(p))).toEqual(p);
    expect(formatParent({ kind: 'ticket', id: 't1' })).toBe('ticket:t1');
  });

  it('refuses unknown kinds and malformed values', () => {
    for (const s of ['', 'call', 'call:', ':c1', 'nope:c1', 'call: c1', 'Call:c1']) {
      expect(parseParent(s)).toBeNull();
    }
  });
});

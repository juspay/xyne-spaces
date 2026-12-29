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

import { DISABLED_QUEUES, QUEUES, queueDefOf } from './registry';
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

/**
 * Queues made with new Bull but left out of the registry: nothing queues on the workspace watch renewal any more, and
 * the team intelligence reports are org-wide, with no record in a workspace to name.
 */
const UNDECLARED = new Set(['watch-renewal-workspace', 'team-intelligence-user-ingestion', 'team-intelligence-team-summary', 'team-intelligence-org-summary']);

const parentOn = (name: string, data: Record<string, unknown>) => {
  const def = queueDefOf(name);
  if (!def) throw new Error(`${name} should be declared`);
  return def.parentOf(data);
};

describe('queue registry', () => {
  it('lists every queue named in a new Bull(...) in src', () => {
    const names = bullQueueNames();
    // The scan itself still finds the queues (guards against a regex that matches nothing).
    expect(names.length).toBeGreaterThan(40);
    const missing = names.filter(({ name }) => queueDefOf(name) === undefined && !UNDECLARED.has(name) && !DISABLED_QUEUES.has(name));
    expect(missing).toEqual([]);
  });

  it('leaves out the queues whose jobs name no record, so queuing on them is refused', () => {
    for (const name of UNDECLARED) expect(queueDefOf(name)).toBeUndefined();
    for (const name of DISABLED_QUEUES) expect(queueDefOf(name)).toBeUndefined();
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

  it('names each per-row job by its row', () => {
    const expected: Array<[string, Record<string, unknown>, Parent]> = [
      ['meet-transcript-call', { action: 'save', callId: 'room-2', workspaceId: 'ws1' }, { kind: 'call', id: 'room-2' }],
      ['personalization-sync-user', { userId: 'u1', workspaceId: 'ws1' }, { kind: 'user', id: 'u1' }],
      ['gmail-poll-mailbox', { sourceId: 's1', workspaceId: 'ws1' }, { kind: 'source', id: 's1' }],
    ];
    for (const [name, data, parent] of expected) {
      const def = queueDefOf(name);
      if (def?.token !== 'perParent') throw new Error(`${name} should be perParent`);
      expect(def.parentOf(data)).toEqual(parent);
    }
  });

  it("names a search indexing job by the row its document is built from, on every Vespa queue", () => {
    const expected: Array<[Record<string, unknown>, Parent]> = [
      [{ schema: 'ticket', docId: 't1' }, { kind: 'ticket', id: 't1' }],
      [{ schema: 'chat_message', docId: 'm1' }, { kind: 'message', id: 'm1' }],
      [{ schema: 'chat_attachment', docId: 'a1' }, { kind: 'attachment', id: 'a1' }],
      [{ schema: 'chat_container', docId: 'ch1' }, { kind: 'channel', id: 'ch1' }],
      [{ schema: 'project', docId: 'p1' }, { kind: 'project', id: 'p1' }],
      [{ schema: 'user', docId: 'u1' }, { kind: 'user', id: 'u1' }],
      [{ schema: 'mail', docId: 'e1' }, { kind: 'email', id: 'e1' }],
      [{ schema: 'app', docId: 'app1' }, { kind: 'app', id: 'app1' }],
      [{ schema: 'call', docId: 'clx-row' }, { kind: 'callRow', id: 'clx-row' }],
      [{ schema: 'file', app: 'CANVAS', docId: 'cv1' }, { kind: 'canvas', id: 'cv1' }],
      [{ schema: 'file', app: 'TRANSCRIPT', docId: 'clx-row' }, { kind: 'callRow', id: 'clx-row' }],
      [{ schema: 'file', app: 'RCA', docId: 'r1' }, { kind: 'rca', id: 'r1' }],
      [{ schema: 'file', app: 'COLLECTIONS', docId: 'f1' }, { kind: 'collectionFile', id: 'f1' }],
      [{ schema: 'file', app: 'CHAT_ATTACHMENT', docId: 'a1' }, { kind: 'attachment', id: 'a1' }],
      [{ schema: 'file', app: 'TICKET_ATTACHMENT', docId: 'a2' }, { kind: 'attachment', id: 'a2' }],
    ];
    for (const name of ['vespa-ingestion', 'vespa-files', 'vespa-backfill-normal', 'vespa-backfill-file']) {
      for (const [data, parent] of expected) {
        expect(parentOn(name, { ...data, jobType: 'feed', workspaceId: 'ws1' })).toEqual(parent);
        expect(parentOn(name, { ...data, jobType: 'update' })).toEqual(parent);
      }
    }
  });

  it('marks a search index delete as for a row already gone', () => {
    expect(parentOn('vespa-ingestion', { schema: 'ticket', jobType: 'delete', docId: 't1', workspaceId: 'ws1' })).toEqual({ kind: 'ticket', id: 't1', gone: true });
    expect(parentOn('vespa-files', { schema: 'file', app: 'CANVAS', jobType: 'delete', docId: 'cv1' })).toEqual({ kind: 'canvas', id: 'cv1', gone: true });
  });

  it('refuses a search job with no row to name, or no docId', () => {
    expect(() => parentOn('vespa-ingestion', { schema: 'memory', jobType: 'feed', docId: 'x1' })).toThrow(/no row to name/);
    expect(() => parentOn('vespa-files', { schema: 'file', jobType: 'feed', docId: 'x1' })).toThrow(/no row to name/);
    expect(() => parentOn('vespa-ingestion', { schema: 'ticket', jobType: 'feed', workspaceId: 'ws1' })).toThrow(/docId/);
  });

  it('names the tagged record, a rendition\'s attachment, and a decision\'s email or record', () => {
    expect(parentOn('tag-generation', { sourceType: 'desk-email', sourceId: 'e1', workspaceId: 'ws1' })).toEqual({ kind: 'email', id: 'e1' });
    expect(parentOn('tag-generation', { sourceType: 'desk-ticket', sourceId: 't1', workspaceId: 'ws1' })).toEqual({ kind: 'ticket', id: 't1' });
    expect(() => parentOn('tag-generation', { sourceType: 'other', sourceId: 'x1', workspaceId: 'ws1' })).toThrow(/no row to name/);
    for (const name of ['heic-renditions', 'video-renditions']) {
      expect(parentOn(name, { storagePath: 'attachments/a1', attachmentId: 'a1', workspaceId: 'ws1' })).toEqual({ kind: 'attachment', id: 'a1' });
      expect(() => parentOn(name, { storagePath: 'attachments/a1', workspaceId: 'ws1' })).toThrow(/attachmentId/);
    }
    expect(parentOn('decision-evaluation', { input: { emailId: 'e1', channelId: 'ch1' }, parent: 'ticket:t1' })).toEqual({ kind: 'email', id: 'e1' });
    expect(parentOn('decision-evaluation', { state: 's', parent: 'ticket:t1', workspaceId: 'ws1' })).toEqual({ kind: 'ticket', id: 't1' });
    expect(() => parentOn('decision-evaluation', { state: 's', workspaceId: 'ws1' })).toThrow(/emailId or parent/);
    expect(() => parentOn('decision-evaluation', { state: 's', parent: 'workspace:ws1' })).toThrow(/emailId or parent/);
  });

  it('declares every queue perParent, and no queue it does not list', () => {
    for (const def of QUEUES) expect(def.token).toBe('perParent');
    for (const name of ['meet-bot', 'meet-transcript', 'personalization-sync', 'gmail-poll', 'no-such-queue']) {
      expect(queueDefOf(name)).toBeUndefined();
    }
  });
});

describe('scope parents', () => {
  it('formats and parses back', () => {
    const parents: Parent[] = [
      { kind: 'call', id: 'clx1' },
      { kind: 'workflowRun', id: 'run-1' },
      { kind: 'callRow', id: 'clx1' },
      { kind: 'collectionFile', id: 'f1' },
      { kind: 'message', id: 'a:b' },
    ];
    for (const p of parents) expect(parseParent(formatParent(p))).toEqual(p);
    expect(formatParent({ kind: 'ticket', id: 't1' })).toBe('ticket:t1');
  });

  it('refuses unknown kinds and malformed values', () => {
    for (const s of ['', 'call', 'call:', ':c1', 'nope:c1', 'call: c1', 'Call:c1', 'workspace:ws1', 'org:o1']) {
      expect(parseParent(s)).toBeNull();
    }
  });
});

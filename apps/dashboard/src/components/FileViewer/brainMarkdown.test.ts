import { describe, expect, it } from 'vitest';
import { brainHeader, brainLinkTarget, kbPathFor, linkifyBrainMarkdown } from './brainMarkdown';

describe('linkifyBrainMarkdown', () => {
  it('links footnote sources, reference definitions and wiki links', () => {
    const page = [
      'Zero was replaced [sync][1].[^1]',
      '',
      '- 2026-12-01 [[zero-outage|Zero outage]] — it broke',
      '| [[sync-engine\\|Sync engine]] | done |',
      'See [[vespa]].',
      '',
      '[1]: [[sync-engine|Sync engine]]',
      '[^1]: s_9ac31e07b2d4 · 2026-12-03',
    ].join('\n');
    expect(linkifyBrainMarkdown(page).split('\n')).toEqual([
      'Zero was replaced [sync][1].[^1]',
      '',
      '- 2026-12-01 [Zero outage](#brain-page:zero-outage) — it broke',
      '| [Sync engine](#brain-page:sync-engine) | done |',
      'See [vespa](#brain-page:vespa).',
      '',
      '[1]: #brain-page:sync-engine',
      '[^1]: [s_9ac31e07b2d4](#brain-source:s_9ac31e07b2d4) · 2026-12-03',
    ]);
  });

  it('leaves code, longer ids and other text alone', () => {
    const md = [
      '```',
      '[[x]] s_9ac31e07b2d4',
      '```',
      '`s_9ac31e07b2d4` s_9ac31e07b2d4ff xs_9ac31e07b2d4',
      'plain',
    ].join('\n');
    expect(linkifyBrainMarkdown(md)).toBe(md);
  });
});

describe('brainHeader', () => {
  it('shows a task as its text and the details it has', () => {
    const task = [
      '---',
      'taskId: t_0e30d06ff9d1',
      'task: Create an event for the call_validation room',
      'owner: null',
      'for: null',
      'due: null',
      'state: committed',
      'track: call-validation-room',
      'ticket: null',
      'createdFrom: s_7eef6cdc56f4',
      'updatedAt: 2026-02-18',
      '---',
      '## History',
      '- 2026-02-18 · committed · The team agreed [s_7eef6cdc56f4]',
    ].join('\n');
    expect(brainHeader(task).split('\n')).toEqual([
      '# Create an event for the call\\_validation room',
      '',
      '**State:** committed · **Owner:** not named · **Track:** [[call-validation-room]] · **From:** s_7eef6cdc56f4 · **Updated:** 2026-02-18',
      '',
      '## History',
      '- 2026-02-18 · committed · The team agreed [s_7eef6cdc56f4]',
    ]);
  });

  it('shows a page as its title and details', () => {
    const page = [
      '---',
      'slug: 2026-02-18-sync',
      'title: "Sync: *why*"',
      'type: event',
      'kind: meeting',
      'date: 2026-02-18',
      'affects: [sync-engine]',
      'participants: [Asha Rao, shivral-somani]',
      'oneLiner: They <b>agreed</b>',
      'status: draft',
      '---',
      '',
      'Body.',
    ].join('\r\n');
    expect(brainHeader(page)).toBe(
      '# Sync: \\*why\\*\n\n**Kind:** meeting · **Date:** 2026-02-18 · **About:** [[sync-engine]] · **People:** Asha Rao, [[shivral-somani]]\n\nBody.',
    );
    // The title its text starts with is not repeated.
    expect(
      brainHeader('---\ntitle: Sync\ntype: thing\nkind: track\n---\n# Sync engine\n\nIt syncs.'),
    ).toBe('# Sync engine\n\n**Kind:** track\n\nIt syncs.');
  });

  it('leaves any other file as written', () => {
    const upload = '---\ntitle: My notes\n---\ntext';
    expect(brainHeader(upload)).toBe(upload);
    const broken = '---\ntaskId: t_0e30d06ff9d1\n  bad: [\n---\ntext';
    expect(brainHeader(broken)).toBe(broken);
    expect(brainHeader('no header')).toBe('no header');
  });
});

describe('brainLinkTarget', () => {
  it('reads only well-formed brain links', () => {
    expect(brainLinkTarget('#brain-source:s_9ac31e07b2d4')).toEqual({
      kind: 'source',
      id: 's_9ac31e07b2d4',
    });
    expect(brainLinkTarget('#brain-page:sync-engine')).toEqual({ kind: 'page', id: 'sync-engine' });
    expect(brainLinkTarget('#brain-source:nope')).toBeNull();
    expect(brainLinkTarget('https://example.com')).toBeNull();
    // A malformed escape is no link; it must not throw while the page renders.
    expect(brainLinkTarget('#brain-page:%E0')).toBeNull();
    expect(brainLinkTarget('#brain-source:%zz')).toBeNull();
    expect(brainLinkTarget(undefined)).toBeNull();
  });
});

describe('kbPathFor', () => {
  it('opens the file under the KB screen in use', () => {
    const url = '/W1/knowledge-base/_/U1/root/fd/item?version=2';
    expect(kbPathFor(url, '/W1/knowledge-base/_/U1/root/fd/other')).toBe(url);
    expect(kbPathFor(url, '/W1/ai/knowledge/_/U1/root/fd/other')).toBe(
      '/W1/ai/knowledge/_/U1/root/fd/item?version=2',
    );
  });
});

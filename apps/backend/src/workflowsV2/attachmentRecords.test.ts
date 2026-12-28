/**
 * The two attachment tables (files, and what uses each): recording, linking without duplicates,
 * rerun copies and a run's reads. Run against a small in-memory stand-in for the two tables.
 */
type File = { id: string; handle: string; workspaceId: string; uploadedByUserId: string | null };
type Link = { id: string; attachmentId: string; workflowId: string; executionId: string | null; workspaceId: string };
type Where = Record<string, unknown>;

const files: File[] = [];
const links: Link[] = [];
let nextId = 0;

/** Matches the few filter shapes attachmentRecords.ts uses. */
const matches = (row: Record<string, unknown>, where: Where): boolean =>
  Object.entries(where).every(([key, want]) => {
    if (key === 'OR') return (want as Where[]).some((part) => matches(row, part));
    if (want !== null && typeof want === 'object' && 'in' in (want as object)) return ((want as { in: unknown[] }).in).includes(row[key]);
    return (row[key] ?? null) === want;
  });

jest.mock('@/database/client', () => ({
  db: {
    workflowAttachment: {
      findUnique: async ({ where }: { where: Where }) => files.find((f) => matches(f, where)) ?? null,
      findMany: async ({ where }: { where: Where }) => files.filter((f) => matches(f, where)),
      createMany: async ({ data }: { data: Array<Omit<File, 'id'>> }) => {
        for (const row of data) {
          if (!files.some((f) => f.handle === row.handle)) files.push({ id: `f${++nextId}`, ...row, uploadedByUserId: row.uploadedByUserId ?? null });
        }
      },
    },
    workflowAttachmentLink: {
      findMany: async ({ where, take }: { where: Where; take?: number }) => {
        const found = links.filter((l) => matches(l, where)).sort((a, b) => Number(a.executionId !== null) - Number(b.executionId !== null));
        return take === undefined ? found : found.slice(0, take);
      },
      findFirst: async ({ where }: { where: Where }) => links.find((l) => matches(l, where)) ?? null,
      createMany: async ({ data }: { data: Array<Omit<Link, 'id'>> }) => {
        for (const row of data) links.push({ id: `l${++nextId}`, ...row });
      },
    },
  },
}));

import { copyRunLinks, getAttachmentRecord, linkAttachments, recordAttachments, runMayRead } from './attachmentRecords';

const file = (handle: string, uses?: Array<{ workflowId: string; executionId?: string }>) => ({
  handle,
  workspaceId: 'ws1',
  uploadedByUserId: 'alice',
  fileName: handle,
  mimeType: 'application/pdf',
  sizeBytes: 3,
  ...(uses ? { uses } : {}),
});

beforeEach(() => {
  files.length = 0;
  links.length = 0;
});

describe('attachment records', () => {
  it('records a file once, and an unused upload has no uses', async () => {
    await recordAttachments([file('a')]);
    await recordAttachments([file('a')]);
    expect(files).toHaveLength(1);
    expect(await getAttachmentRecord('a')).toEqual(
      expect.objectContaining({ handle: 'a', uploadedByUserId: 'alice', workflowIds: [], executionIds: [] }),
    );
  });

  it('records a step’s file with its run from the start', async () => {
    await recordAttachments([file('out', [{ workflowId: 'wfA', executionId: 'ex1' }])]);
    expect(await getAttachmentRecord('out')).toEqual(expect.objectContaining({ workflowIds: ['wfA'], executionIds: ['ex1'] }));
  });

  it('adds each use once, workflow-wide and per run', async () => {
    await recordAttachments([file('a')]);
    await linkAttachments(['a'], { workflowId: 'wfA' });
    await linkAttachments(['a'], { workflowId: 'wfA' });
    await linkAttachments(['a'], { workflowId: 'wfA', executionId: 'ex1' });
    await linkAttachments(['a'], { workflowId: 'wfA', executionId: 'ex1' });
    expect(links.map((l) => l.executionId)).toEqual([null, 'ex1']);
    expect(links.every((l) => l.workspaceId === 'ws1')).toBe(true);
  });

  it('leaves a handle with no file row alone (stored before these tables)', async () => {
    await linkAttachments(['legacy'], { workflowId: 'wfA' });
    expect(links).toEqual([]);
    expect(await getAttachmentRecord('legacy')).toBeNull();
    expect(await runMayRead('legacy', { workflowId: 'wfX', executionId: 'exX' })).toBe(true);
  });

  it('gives a rerun its source run’s files', async () => {
    await recordAttachments([file('a'), file('b')]);
    await linkAttachments(['a', 'b'], { workflowId: 'wfA', executionId: 'ex1' });
    await copyRunLinks('ex1', 'ex9');
    await copyRunLinks('ex1', 'ex9');
    expect(links.filter((l) => l.executionId === 'ex9')).toHaveLength(2);
  });

  it('lets a run read only files used by its workflow or by itself', async () => {
    await recordAttachments([file('a')]);
    await linkAttachments(['a'], { workflowId: 'wfA', executionId: 'ex1' });
    expect(await runMayRead('a', { workflowId: 'wfA', executionId: 'ex2' })).toBe(true);
    expect(await runMayRead('a', { workflowId: 'wfB', executionId: 'ex1' })).toBe(true);
    expect(await runMayRead('a', { workflowId: 'wfB', executionId: 'ex5' })).toBe(false);
  });
});

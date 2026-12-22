const mockPages = { updateMany: jest.fn(), findUnique: jest.fn(), create: jest.fn() };
jest.mock('@/database/client', () => ({ db: { brainPage: mockPages } }));

import { nameDigest } from '@xyne/brain-core';
import { UnreadableString } from '@xyne/spec';
import { extractNameDigests, setTextHashKey } from '@xyne/transform';
import { savePageRow, saveTaskRow } from '../brainPageRow';
import { personKeyOfName } from '../brainPersonKeys';

const fields = { kind: 'track', date: '', partOf: '', affects: [], causedBy: [], supersedes: [], links: [], sourceIds: [], state: '', updatedAt: '2026-12-22' };
const save = (fileVersion: number) =>
  savePageRow({ ownerId: 'u1', workspaceId: 'w1', fileId: 'f1', fileVersion, slug: 'pay', type: 'thing', fields, people: [], owner: { digest: '', name: null }, title: UnreadableString.make('t'), oneLiner: null });

beforeAll(() => setTextHashKey('ab'.repeat(32)));

describe('savePageRow', () => {
  beforeEach(() => {
    for (const fn of Object.values(mockPages)) fn.mockReset();
  });

  it('replaces only a row of the same or an older version of the file, or of another file', async () => {
    mockPages.updateMany.mockResolvedValue({ count: 1 });
    await save(2);
    expect(mockPages.updateMany.mock.calls[0][0].where).toEqual({
      ownerUserId: 'u1', slug: 'pay', OR: [{ fileId: { not: 'f1' } }, { fileVersion: { lte: 2 } }],
    });
    expect(mockPages.create).not.toHaveBeenCalled();
  });

  it('leaves a newer row alone', async () => {
    mockPages.updateMany.mockResolvedValue({ count: 0 });
    mockPages.findUnique.mockResolvedValue({ id: 'r1' });
    await save(1);
    expect(mockPages.create).not.toHaveBeenCalled();
  });

  it('creates a missing row, and settles with another writer that created it first', async () => {
    mockPages.updateMany.mockResolvedValue({ count: 0 });
    mockPages.findUnique.mockResolvedValue(null);
    mockPages.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
    await save(1);
    expect(mockPages.create.mock.calls[0][0].data).toMatchObject({ ownerUserId: 'u1', slug: 'pay', fileVersion: 1 });
    expect(mockPages.updateMany).toHaveBeenCalledTimes(2);
  });
});

describe("a row's people", () => {
  const saved = () => mockPages.updateMany.mock.calls[0][0].data as Record<string, unknown>;
  const name = (value: string) => ({ digest: nameDigest(value), name: UnreadableString.make(value) });
  const key = (value: string, brain = 'u1') => personKeyOfName(brain, value);

  beforeEach(() => {
    for (const fn of Object.values(mockPages)) fn.mockReset();
    mockPages.updateMany.mockResolvedValue({ count: 1 });
  });

  it('are keys, and the shown name stays sealed: neither a name nor its digest is stored', async () => {
    await savePageRow({
      ownerId: 'u1', workspaceId: 'w1', fileId: 'f1', fileVersion: 1, slug: 'sync-up', type: 'event', fields: { ...fields, kind: 'meeting' },
      people: ['Asha K', 'Ravi P'].map(nameDigest), owner: name('Asha K'), title: UnreadableString.make('t'), oneLiner: null,
    });
    const { personKeys, owner, ownerKey, ...rest } = saved();
    expect(personKeys).toEqual([key('asha-k'), key('RAVI P')]);
    expect(ownerKey).toBe(key('Asha K'));
    expect(owner).toBeInstanceOf(UnreadableString);
    const readable = JSON.stringify([personKeys, ownerKey, Object.values(rest).filter((v) => !(v instanceof UnreadableString))]);
    for (const leak of ['Asha', 'asha', 'Ravi', nameDigest('Asha K'), nameDigest('Ravi P')]) expect(readable).not.toContain(leak);
  });

  it("of a person page are its own names, its page's name first", async () => {
    await savePageRow({
      ownerId: 'u1', workspaceId: 'w1', fileId: 'f1', fileVersion: 1, slug: 'asha-k', type: 'thing', fields: { ...fields, kind: 'person' },
      people: [nameDigest('Ash')], owner: { digest: '', name: UnreadableString.make('') }, title: null, oneLiner: null,
    });
    expect(saved()).toMatchObject({ personKeys: [key('Asha K'), key('Ash')], owner: null, ownerKey: null });
  });

  it('of a task tell who does it from who it is for', async () => {
    const task = { due: '', state: 'committed', track: '', ticket: '', createdFrom: '', updatedAt: '', firstDate: '', firstSourceId: '', lastDate: '', sourceIds: [] };
    await saveTaskRow({ ownerId: 'u1', workspaceId: 'w1', fileId: 'f1', fileVersion: 1, taskId: 't_1', fields: task, owner: name('Asha K'), for: name('Ravi P'), taskText: null });
    expect(saved()).toMatchObject({ personKeys: [key('Asha K'), key('Ravi P')], ownerKey: key('Asha K'), taskForKey: key('Ravi P') });
  });

  it('have another key in another Brain', () => {
    expect(key('Asha K', 'u2')).not.toBe(key('Asha K'));
    expect(key('--')).toBeNull();
  });

  it("have the same digest from the write's fact as from the file job", () => {
    const names = ['Asha K', 'asha-k', 'Zoë  Müller', 'आशा के', '--'];
    expect(extractNameDigests(names.join('\n'))).toEqual([nameDigest('Asha K'), nameDigest('zoë müller'), nameDigest('आशा के')]);
    expect(extractNameDigests('')).toEqual([]);
  });
});

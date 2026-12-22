import { UnreadableString } from '@xyne/spec';
import { generatedBlocks, type BrainPageRow } from '../brainGenerated';

jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/services/encryption/unreadableBuilder', () => ({ composeBatch: jest.fn() }));

const box = (v: string) => UnreadableString.make(v);
const row = (over: Partial<BrainPageRow> & { slug: string }): BrainPageRow => ({
  pageId: `p_${over.slug}`, type: 'thing', kind: 'track', date: null, partOf: null, affects: [], causedBy: [], supersedes: [], participants: [],
  title: box(`T-${over.slug}`), oneLiner: box(`O-${over.slug}`), taskText: null, state: null, owner: null, taskFor: null, aliases: [], pageUpdatedAt: null,
  due: null, ticket: null, createdFrom: null, firstSourceId: null, lastDate: null, ...over,
});
const task = (over: Partial<BrainPageRow> & { slug: string }) => row({ type: 'task', kind: 'task', title: null, oneLiner: null, taskText: box('Write the runbook'), state: 'committed', ...over });

const brain = [
  row({ slug: 'pay' }),
  row({ slug: 'cutover', type: 'event', kind: 'status', date: '2026-12-03', state: 'done', affects: ['pay'] }),
  task({ slug: 't_1', partOf: 'pay', owner: 'Asha {{v:0}}', date: '2026-12-01', due: '2026-12-26', pageUpdatedAt: '2026-12-20' }),
];

describe('generatedBlocks', () => {
  it('builds only the pages asked for, with sealed text as placeholders numbered from 0', () => {
    const blocks = generatedBlocks(brain, ['p_pay', 'p_not-in-this-brain'], undefined, '2026-12-22');
    expect([...blocks.keys()]).toEqual(['p_pay']);
    const { block, values } = blocks.get('p_pay')!;
    expect(block).toContain('2026-12-03');
    expect(block).not.toMatch(/T-cutover|O-cutover|runbook/);
    const named = [...block.matchAll(/\{\{v:(\d+)\}\}/g)].map((m) => Number(m[1]));
    expect(new Set(named)).toEqual(new Set(values.map((_, i) => i)));
  });

  it('never lets plain text read as a placeholder', () => {
    expect(generatedBlocks(brain, ['p_pay'], undefined, '2026-12-22').get('p_pay')!.block).toContain('Asha { {v:0}}');
  });

  it('is as of the day it is opened: a task turns overdue with no change to the Brain', () => {
    const on = (day: string) => generatedBlocks(brain, ['p_pay'], undefined, day).get('p_pay')!.block;
    expect(on('2026-12-26')).not.toContain('overdue');
    expect(on('2026-12-27')).toContain('overdue');
  });

  it('leaves out a page with nothing to show', () => {
    expect(generatedBlocks([row({ slug: 'a' })], ['p_a'], undefined, '2026-12-22').size).toBe(0);
  });
});

import { api, requestPathsOf, UnreadableString } from '@xyne/spec';
import { openResponseFields } from '@/framework/unreadableResponse';
import { EVENT_KINDS, ROW_LIMITS, THING_KINDS } from '@xyne/brain-core';

const pageFields = api.vespaSearch.claw.brainPageWrite.body.shape.fields;
const taskFields = api.vespaSearch.claw.brainTaskWrite.body.shape.fields;
const S1 = 's_0123456789ab';

const page = (over: Record<string, unknown> = {}) => ({
  kind: 'track', date: '', sourceIds: [S1],
  state: '', updatedAt: '2026-12-07', ...over,
});

/** The contract keeps its own copy of brain-core's values (it can't import it): these keep the two the same. */
describe('the row fields a Brain write may send', () => {
  it('takes every kind brain-core has, and no other word', () => {
    expect([...pageFields.shape.kind.options].sort()).toEqual([...THING_KINDS, ...EVENT_KINDS].sort());
    expect(pageFields.safeParse(page({ kind: 'the Acme deal' })).success).toBe(false);
  });

  it('takes only source ids as source ids, on a page and a task', () => {
    expect(pageFields.safeParse(page()).success).toBe(true);
    for (const fields of [pageFields, taskFields]) {
      expect(fields.shape.sourceIds.safeParse([S1]).success).toBe(true);
      expect(fields.shape.sourceIds.safeParse(['what Acme said']).success).toBe(false);
    }
  });

  it("has brain-core's limits", () => {
    const { sourceIds } = pageFields.shape;
    expect(sourceIds.safeParse(Array(ROW_LIMITS.sourceIds).fill(S1)).success).toBe(true);
    expect(sourceIds.safeParse(Array(ROW_LIMITS.sourceIds + 1).fill(S1)).success).toBe(false);
  });

  it('names a page only in a sealed field: a slug can name a person', () => {
    const { brainPageWrite, brainTaskWrite, brainFileRead, brainPageVersions, brainPagesCheck, brainTaskSearch, brainTaskId } = api.vespaSearch.claw;
    const names = ['partOf', 'affects', 'causedBy', 'supersedes', 'links', 'track', 'slug', 'page'];
    for (const { shape } of [pageFields, taskFields]) for (const name of names) expect(Object.keys(shape)).not.toContain(name);
    expect(requestPathsOf(brainPageWrite.body).unreadable).toEqual(expect.arrayContaining(['slug', 'partOf', 'affects', 'causedBy', 'supersedes', 'links']));
    expect(requestPathsOf(brainTaskWrite.body).unreadable).toContain('track');
    expect(requestPathsOf(brainTaskSearch.body).unreadable).toContain('track');
    expect([brainFileRead, brainPageVersions, brainPagesCheck, brainTaskId].map(({ body }) => requestPathsOf(body as never).unreadable)).toEqual([['id'], ['pages'], ['pages'], ['task']]);
    expect(requestPathsOf(api.vespaSearch.brainLink.body).unreadable).toEqual(['page']);
  });

  it('has no readable place for a name: names are sealed fields of their own', () => {
    for (const { shape } of [pageFields, taskFields]) {
      for (const field of ['participants', 'people', 'owner', 'for', 'aliases']) expect(Object.keys(shape)).not.toContain(field);
    }
    expect(requestPathsOf(api.vespaSearch.claw.brainPageWrite.body).unreadable).toEqual(expect.arrayContaining(['people', 'owner']));
    expect(requestPathsOf(api.vespaSearch.claw.brainTaskWrite.body).unreadable).toEqual(expect.arrayContaining(['owner', 'for']));
  });
});

/** What a route sends for `answer`: its sealed fields opened (as ciphertext, for the caller's key), then checked against its contract. */
const sent = (route: { response: { parse: (value: unknown) => unknown } }, answer: unknown) => openResponseFields(route as never, answer, (opened) => route.response.parse(opened));

describe('an answer that names pages', () => {
  const claw = api.vespaSearch.claw;
  const slug = UnreadableString.make('ENC:v1|dek-w1|x');
  const page = `p_${'0a'.repeat(10)}`;

  it('goes out with their sealed names: the products and tracks a build starts with, the pages a check is about', () => {
    const started = { success: true, busy: false, runId: 'r', items: [], today: '2026-12-23', containers: [{ page, slug, kind: 'product', partOf: null }, { page, slug: null, kind: 'track', partOf: page }] };
    expect(sent(claw.brainBuildClaim, started)).toMatchObject({ containers: [{ slug: 'ENC:v1|dek-w1|x' }, { slug: null }] });
    expect(sent(claw.brainBuildClaim, { success: true, busy: true })).toEqual({ success: true, busy: true });
    const checked = { success: true, problems: [{ page, problems: ['x'] }], names: [{ page, slug }] };
    expect(sent(claw.brainPagesCheck, checked)).toMatchObject({ names: [{ slug: 'ENC:v1|dek-w1|x' }] });
  });
});

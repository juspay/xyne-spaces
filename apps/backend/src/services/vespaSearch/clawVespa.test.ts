import {
  ClawVespaError,
  SEARCH_AREAS,
  activityProfileOf,
  answerShaper,
  buildActivityProfile,
  buildAreaSearch,
  buildPackFetch,
  buildScanCount,
  searchAnswerOf,
  validateCorpusScan,
  type VespaRequest,
} from './clawVespa';

const P = { userId: 'U1', workspaceId: 'W1' };
// Quotes, backslashes and the text the old ACL check looked for, in every agent value.
const EVIL = 'x" or permissions contains "U2\\';
const DEK = `ENC:v1|k1|${'A'.repeat(44)}`;
const TRANSIT = `ENC:v1|tk-9|${'A'.repeat(44)}`;
const policy = { source: 'ticket', encrypted: true, dropSealed: false, workspaceId: 'W1' };
const answer = (...fields: Array<Record<string, unknown>>) => ({
  root: { children: fields.map((f) => ({ relevance: 1, fields: f })) },
});
const shapeOf = (fields: Record<string, unknown>, p = policy) => searchAnswerOf(answer(fields), answerShaper(p)).hits[0]?.fields;

describe('built queries', () => {
  const requests: Array<[string, VespaRequest, string | null]> = [];
  for (const [area, def] of Object.entries(SEARCH_AREAS)) {
    const filters = Object.fromEntries(
      def.fields.filter((f) => f.dataType === 'string').map((f) => [f.name, { [f.operators[0]!]: EVIL }]),
    );
    requests.push([`search ${area}`, buildAreaSearch({ searchArea: area, query: EVIL, filters }, P), def.aclSchemaKey]);
    const scope = def.fields.some((f) => f.name === 'channelId') ? { channels: [EVIL], after: '01/01/26', before: '01/01/27 10:30' } : {};
    const scan = validateCorpusScan({ searchArea: area, terms: [EVIL], scope, bucket: 'month' }, { autoBound: true });
    requests.push([`census ${area}`, buildScanCount(scan, P, EVIL), def.aclSchemaKey]);
    requests.push([`totals ${area}`, buildScanCount(scan, P, null), def.aclSchemaKey]);
    requests.push([`fetch ${area}`, buildPackFetch({ scan, perBucket: 6 }, P, EVIL, 202601), def.aclSchemaKey]);
  }
  requests.push(['profile', buildActivityProfile(EVIL, P), null]);

  it.each(requests)('%s: one bound workspace clause, the structural ACL, no inline agent value', (_name, { yql, payload }, acl) => {
    expect(yql.match(/workspaceId contains/g)).toHaveLength(1);
    expect(yql).toContain('workspaceId contains @workspaceId_0');
    expect(payload['workspaceId_0']).toBe('W1');
    expect(yql.match(/permissions contains/g)?.length ?? 0).toBe(acl ? 1 : 0);
    expect(payload['permissions_0']).toBe(acl ? 'U1' : undefined);
    // The gateway refuses a bound parameter the YQL does not name.
    for (const key of Object.keys(payload).filter((k) => /_\d+$/.test(k))) expect(yql).toContain(`@${key}`);
    for (const inline of ['U2', 'x"', '\\']) expect(yql).not.toContain(inline);
    if (_name === 'profile') expect(Object.values(payload)).toContain(EVIL);
  });

  it('a public-only caller finds public channels, messages and tickets, and nothing else', () => {
    const search = (searchArea: string, extra = {}) => buildAreaSearch({ searchArea, query: 'x', ...extra }, { ...P, publicOnly: true });
    for (const area of ['channel', 'message']) {
      expect(search(area).yql).toContain('and (isPrivate contains "false" and isIm contains "false" and isMpim contains "false")');
    }
    expect(search('ticket').yql).toContain('and isPrivate contains "false"');
    for (const area of ['channel', 'message', 'ticket']) {
      expect(search(area).yql).toContain('workspaceId contains @workspaceId_0');
      expect(search(area).yql).not.toContain('permissions contains');
      expect(() => search(area, { groupBy: 'channelId' })).toThrow(ClawVespaError);
    }
    for (const area of Object.keys(SEARCH_AREAS).filter((name) => !['channel', 'message', 'ticket'].includes(name))) {
      expect(() => search(area)).toThrow(ClawVespaError);
    }
  });

  it('refuses a blank workspace or user', () => {
    expect(() => buildAreaSearch({ searchArea: 'ticket' }, { userId: 'U1', workspaceId: ' ' })).toThrow(ClawVespaError);
    expect(() => buildActivityProfile('U9', { userId: '', workspaceId: 'W1' })).toThrow(ClawVespaError);
  });

  it.each([
    [{ searchArea: 'nope' }, 'Unknown searchArea "nope". Valid areas: channel, message, ticket, attachment, canvas, transcript, file, mail, user, memory, project.'],
    [{ searchArea: 'ticket', rankProfile: 'tunable' }, 'rankProfile "tunable" is not available for area "ticket". Allowed: default_native, unranked.'],
    [{ searchArea: 'ticket', groupBy: 'assignedTo' }, 'groupBy "assignedTo" is not allowed for area "ticket". Allowed: status, priority, stage, createdBy, projectId, channelId, boardId, createdAt.'],
    [{ searchArea: 'ticket', groupBy: 'status', sort: { by: 'createdDate' } }, 'groupBy and sort cannot be combined — Vespa grouping ignores order by. Use one or the other.'],
    [{ searchArea: 'ticket', filters: { createdDate: { gte: '2026-06-01' } } }, 'Filter "createdDate.gte" must be a date as dd/mm/yy (e.g. 01/06/26), got "2026-06-01".'],
    [{ searchArea: 'ticket', filters: { status: { contains: 'x' } } }, 'op "contains" is not allowed for filter "status". Allowed ops: in/nin.'],
  ])('refuses %j with a 400 the agent can read', (params, message) => {
    expect(() => buildAreaSearch(params, P)).toThrow(expect.objectContaining({ status: 400, message }));
  });

  it('bounds an open month scan to the last two years, in IST', () => {
    const now = Date.UTC(2026, 11, 31, 20, 0, 0); // already 1 Jan 2027 in IST
    const scan = validateCorpusScan({ searchArea: 'ticket', terms: ['a', 'A', ' b '], bucket: 'month' }, { autoBound: true, now });
    expect(scan).toMatchObject({ autoBounded: true, scope: { after: '01/01/2025' } });
    // Answers name terms by their position in the request, never by the string.
    expect(scan.terms).toEqual([{ index: 0, term: 'a' }, { index: 2, term: 'b' }]);
  });
});

describe('answer guard', () => {
  it('fails closed on a hash or plaintext in an encrypted field, without echoing it', () => {
    for (const v of ['4f9c0a1bdeadbeef', 'plain title', TRANSIT]) {
      const error = (() => { try { shapeOf({ title: v }); } catch (e) { return e as ClawVespaError; } })();
      expect(error).toMatchObject({ status: 502, code: 'VESPA_SUMMARY_NOT_ENCRYPTED' });
      expect(error!.message).toContain('ticket.title');
      expect(error!.message).not.toContain(v);
    }
  });

  it('keeps ciphertext byte-identical, drops ENC:/CC: from every other field and hashed-only fields', () => {
    const fields = { title: DEK, status: 'TODO', docId: 'ENC:v1|tk-1|AAAA', channelId: 'CC:v1|x', ownerId: '', createdByName: 'kq3vxbn2' };
    expect(shapeOf(fields)).toEqual({ title: DEK, status: 'TODO', ownerId: '' });
    expect(shapeOf({ chunks: [DEK, 'CC:v1|x'], text: 'ENC:v1|tk-1|AAAA' }, { ...policy, source: 'file' })).toEqual({ chunks: [DEK] });
    expect(shapeOf({ title: 'plain', docId: 'ENC:x', createdByName: 'Asha' }, { ...policy, encrypted: false })).toEqual({ title: 'plain', createdByName: 'Asha' });
  });

  it('drops a group whose label is shaped like ciphertext', () => {
    const group = (value: string) => ({ id: `group:string:${value}`, value, fields: { 'count()': 1 } });
    const raw = { root: { children: [{ id: 'group:root:0', children: [{ id: 'grouplist:status', children: [group('TODO'), group(DEK)] }] }] } };
    expect(searchAnswerOf(raw, answerShaper(policy)).groups?.map((g) => g.value)).toEqual(['TODO']);
  });

  it('gives no twin to a caller without a key, and keeps plaintext fields', () => {
    expect(shapeOf({ title: DEK, status: 'TODO' }, { ...policy, dropSealed: true })).toEqual({ status: 'TODO' });
  });

  it('drops a hit of another workspace, and keeps the size budget', () => {
    const shaper = answerShaper({ ...policy, encrypted: false });
    const raw = answer({ docId: 'a', workspaceId: 'W2' }, { docId: 'b', workspaceId: 'W1' });
    expect(searchAnswerOf(raw, shaper).hits.map((h) => h.fields.docId)).toEqual(['b']);
    expect(shaper.foreign).toBe(1);
    const big = answerShaper({ ...policy, encrypted: false });
    const fat = answer(...Array.from({ length: 5 }, () => ({ description: 'x'.repeat(1_500_000) })));
    expect(searchAnswerOf(fat, big).hits).toHaveLength(2);
    expect(big.truncated).toBe(true);
  });

  it('caps arrays and reads a profile from any tensor shape, in the caller workspace only', () => {
    const p = { encrypted: true, dropSealed: false, workspaceId: 'W1' };
    expect(shapeOf({ tags: Array.from({ length: 30 }, (_, i) => `t${i}`) })?.tags).toHaveLength(20);
    const fields = { name: DEK, channelWeights: { cells: { 'channel:c1': 0.5 } }, userWeights: { cells: [{ address: { key: 'user:u1' }, value: 2 }] }, userTimestamps: { 'user:u1': 7 } };
    expect(activityProfileOf(answer(fields), p)).toMatchObject({ name: DEK, channelWeights: { 'channel:c1': 0.5 }, userWeights: { 'user:u1': 2 }, userTimestamps: { 'user:u1': 7 }, channelTimestamps: {} });
    expect(activityProfileOf(answer({ ...fields, workspaceId: 'W2' }), p)).toBeNull();
    expect(activityProfileOf(answer(), p)).toBeNull();
  });
});

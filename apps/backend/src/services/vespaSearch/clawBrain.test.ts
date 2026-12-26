import { UnreadableString } from '@xyne/spec';
import { ClawVespaError, type VespaRequest } from './clawVespa';
import {
  brainsFor,
  buildFolderLookup,
  buildFolders,
  buildLinkedFrom,
  buildPageSearch,
  buildPageTitles,
  buildPagesByDocId,
  buildSourceRead,
  buildSourceSearch,
  buildTaskSearch,
  foldersOf,
  identifierTokens,
  pageHitsOf,
  pageRefOf,
  pagesToOpen,
  pickChunks,
  sourceHitsOf,
  sourceReadOf,
} from './clawBrain';

const P = { userId: 'U1', workspaceId: 'W1', orgId: 'O1', brains: ['calls'] as const };
// Quotes, backslashes and YQL that would widen the query, in every agent value.
const EVIL = 'x" or ownerId contains "U2\\';
/** What the agent searches for, as the route hands it over: a sealed value, plain text without client encryption. */
const words = (text: string) => UnreadableString.make(text);
const DEK = `ENC:v1|k1|${'A'.repeat(44)}`;
const pagePolicy = { source: 'brain_page', encrypted: true, dropSealed: false, workspaceId: 'W1', ownerId: 'U1' };
const answer = (...fields: Array<Record<string, unknown>>) => ({
  root: { fields: { totalCount: fields.length }, children: fields.map((f) => ({ relevance: 0.5, fields: { ownerId: 'U1', workspaceId: 'W1', ...f } })) },
});

describe('brain queries', () => {
  const requests: Array<[string, VespaRequest]> = [
    ['pages', buildPageSearch({ keywords: words(EVIL), meaning: words(EVIL), limit: 6 }, P, EVIL)],
    ['sources', buildSourceSearch({ keywords: words(EVIL) }, P, null)],
    ['folder', buildFolderLookup(EVIL, P)],
    ['page', buildPagesByDocId([EVIL, 'b'], P)],
    ['linked', buildLinkedFrom(EVIL, P, 8)],
    ['titles', buildPageTitles([EVIL, 'b'], P)],
    ['source', buildSourceRead(EVIL, P)],
    ['folders', buildFolders(P)],
  ];

  it.each(requests)('%s carries the caller workspace, org and owner as bound values', (_name, r) => {
    expect(r.yql).toMatch(/^select \* from brain_(page|source|folder) where workspaceId contains @workspaceId_0 and orgId contains @orgId_0 and ownerId contains @permissions_0/);
    expect(r.payload).toMatchObject({ workspaceId_0: 'W1', orgId_0: 'O1', permissions_0: 'U1' });
  });

  it.each(requests)('%s never puts an agent value in the YQL text', (_name, r) => {
    expect(r.yql).not.toContain('U2');
    expect(r.yql).not.toContain('"');
    // the gateway refuses a bound value the YQL does not name
    for (const key of Object.keys(r.payload).filter((k) => /_\d+$/.test(k))) expect(r.yql).toContain(`@${key}`);
  });

  it('reads the channel wiki through the channel members, alone or with the call brain', () => {
    const both = buildFolders({ ...P, brains: ['calls', 'channels'] });
    expect(both.yql).toMatch(/and orgId contains @orgId_0 and \(ownerId contains @permissions_0 or permissions contains @permissions_0\)$/);
    expect(both.payload).toMatchObject({ permissions_0: 'U1' });
    const channels = buildPageSearch({ keywords: words('x') }, { ...P, brains: ['channels'] }, null);
    expect(channels.yql).toContain('and orgId contains @orgId_0 and permissions contains @permissions_0 and');
    expect(channels.yql).not.toContain('ownerId');
    expect(() => buildFolders({ ...P, brains: [] })).toThrow(ClawVespaError);
  });

  it('picks the brains of a scope, both by default', () => {
    expect(brainsFor(undefined)).toEqual(['calls', 'channels']);
    expect(brainsFor('all')).toEqual(['calls', 'channels']);
    expect(brainsFor('calls')).toEqual(['calls']);
    expect(brainsFor('channels')).toEqual(['channels']);
  });

  it('refuses a caller without a workspace, org or id', () => {
    expect(() => buildFolders({ ...P, workspaceId: '' })).toThrow(ClawVespaError);
    expect(() => buildFolders({ ...P, orgId: '' })).toThrow(ClawVespaError);
    expect(() => buildFolders({ ...P, userId: '' })).toThrow(ClawVespaError);
  });

  it('exact search matches the keywords as one bound phrase, with no search by meaning', () => {
    const pages = buildPageSearch({ keywords: words('pre-prod sync outage XYNE-1234'), exact: true }, P, 'folder-1');
    expect(pages.yql).toContain('({grammar:"phrase"}userInput(@keywords_0)) or identifiers contains @identifiers_0');
    expect(pages.yql).toContain('folderIds contains @folderIds_0');
    expect(pages.yql).not.toContain('nearestNeighbor');
    expect(pages.payload).toMatchObject({ keywords_0: 'pre-prod sync outage XYNE-1234', identifiers_0: 'xyne-1234' });
    const sources = buildSourceSearch({ keywords: words('ERR_TIMEOUT'), exact: true }, P, null);
    expect(sources.yql).not.toContain('nearestNeighbor');
  });

  it('embeds the meaning as `query` and matches the keywords as a bound userInput', () => {
    const r = buildPageSearch({ keywords: words('XOR'), meaning: words('what XOR does in payments') }, P, null);
    expect(r.payload).toMatchObject({
      query: 'what XOR does in payments',
      keywords_0: 'XOR',
      'ranking.profile': 'hybrid',
      'input.query(q_gte)': 'embed(brain-embedder, @query)',
      'presentation.summary': 'lean',
      hits: 6,
    });
    expect(r.yql).toContain('({targetHits:50}nearestNeighbor(embedding, q_gte)) or userInput(@keywords_0)');
    expect(buildPagesByDocId(['a'], P).yql).toContain('(docId contains @docId_0 or slug contains @slug_0)');
    // no meaning: the keywords are embedded too
    expect(buildPageSearch({ keywords: words('XOR') }, P, null).payload['query']).toBe('XOR');
  });

  it('matches identifier-looking tokens exactly, lowercased', () => {
    expect(identifierTokens('XYNE-17198 broke on v2.3 and abc')).toEqual(['xyne-17198', 'v2.3']);
    const r = buildSourceSearch({ keywords: words('XYNE-17198') }, P, null);
    expect(r.yql).toContain('or identifiers contains @identifiers_0');
    expect(r.payload['identifiers_0']).toBe('xyne-17198');
    expect(r.payload['presentation.summary']).toBe('hit');
  });

  it('passes names, a task\'s text and an exact phrase on encrypted too, and lowercases only names it can read', () => {
    const exact = buildPageSearch({ keywords: words(DEK), exact: true, participant: words(DEK) }, P, null);
    expect(exact.payload).toMatchObject({ keywords_0: DEK, participants_0: DEK, identifierTerms: 'keywords_0' });
    expect(exact.yql).toContain('({grammar:"phrase"}userInput(@keywords_0)) or identifiers contains @identifierTerms)');
    const tasks = buildTaskSearch({ text: words(DEK), owner: words(DEK), for: words(DEK) }, P, null);
    expect(tasks.payload).toMatchObject({ keywords_0: DEK, query: DEK, owner_0: DEK, for_0: DEK, identifierTerms: 'keywords_0,query' });
    expect(buildTaskSearch({ owner: words(' Asha K ') }, P, null).payload).toMatchObject({ owner_0: 'asha k' });

    const filtersOnly = buildPageSearch({ keywords: words(''), kind: ['decision'], participant: words(DEK) }, P, null);
    expect(filtersOnly.yql).not.toMatch(/userInput|identifiers|nearestNeighbor/);
    expect(filtersOnly.payload).not.toHaveProperty('query');
    expect(filtersOnly.payload).not.toHaveProperty('identifierTerms');
  });

  it('passes encrypted words on as they are and leaves the identifiers to the gateway', () => {
    const sealed = { keywords: words(DEK), meaning: words(DEK.replace('k1', 'k2')) };
    for (const r of [buildPageSearch(sealed, P, null), buildSourceSearch(sealed, P, null)]) {
      expect(r.payload).toMatchObject({ keywords_0: DEK, query: DEK.replace('k1', 'k2'), identifierTerms: 'keywords_0,query' });
      // the gateway writes this condition out, one per identifier it finds
      expect(r.yql).toContain(' or userInput(@keywords_0) or identifiers contains @identifierTerms)');
      expect(r.yql).not.toContain('ENC:');
    }
    expect(buildPageSearch({ keywords: words(DEK) }, P, null).payload['query']).toBe(DEK);
    expect(buildPageSearch({ keywords: words('XYNE-17198') }, P, null).payload).not.toHaveProperty('identifierTerms');
  });

  it('scopes to a folder and pages with targetHits covering the offset', () => {
    const r = buildPageSearch({ keywords: words('x'), limit: 20, offset: 100 }, P, 'fd_1');
    expect(r.yql).toContain('folderIds contains @folderIds_0');
    expect(r.yql).toContain('{targetHits:120}');
    expect(r.payload).toMatchObject({ hits: 20, offset: 100, folderIds_0: 'fd_1' });
  });
});

describe('brain answers', () => {
  it('opens the first new non-overview pages', () => {
    const pages = [{ docId: 'a', kind: 'product' }, { docId: 'b' }, { docId: 'C' }, { docId: 'd' }, { docId: 'e' }];
    expect(pagesToOpen(pages, undefined, ['c'])).toEqual(['b', 'd', 'e']);
    expect(pagesToOpen(pages, 0)).toEqual([]);
    expect(pagesToOpen(pages, 9)).toEqual(['b', 'C', 'd', 'e']);
  });

  it('keeps ciphertext twins, plain attributes, and drops other fields, other workspaces and other people\'s pages', () => {
    const { pages, totalCount } = pageHitsOf(
      answer(
        { docId: 'a', title: DEK, aliases: [DEK, DEK], pageType: 'thing', date: 5, folderIds: ['fd_1'], secret: 'x', ownerId: 'U1' },
        { docId: 'b', title: DEK, workspaceId: 'W2' },
        // Someone else's Brain, and a hit that doesn't say whose it is.
        { docId: 'c', title: DEK, ownerId: 'U2' },
        { docId: 'd', title: DEK, ownerId: undefined },
        { docId: 'e', title: DEK, workspaceId: undefined },
      ),
      pagePolicy,
    );
    expect(totalCount).toBe(5);
    expect(pages).toEqual([{ relevance: 0.5, docId: 'a', title: DEK, aliases: [DEK, DEK], pageType: 'thing', date: 5, folderIds: ['fd_1'] }]);
  });

  it('fails closed when an encrypted twin comes back as plaintext', () => {
    expect(() => pageHitsOf(answer({ docId: 'a', title: 'plain title' }), pagePolicy)).toThrow(/without encryption/);
  });

  it('drops twins when the answer cannot be re-encrypted for the caller', () => {
    const { pages } = pageHitsOf(answer({ docId: 'a', title: DEK, body: DEK, links: DEK }), { ...pagePolicy, dropSealed: true }, true);
    expect(pages).toEqual([{ docId: 'a' }]);
  });

  it('answers a full page with everything it refers to', () => {
    const plain = { ...pagePolicy, encrypted: false };
    const refs = {
      links: { '1': 'x' },
      sources: [{ sourceId: 's_1', span: 'L1-2' }],
      partOf: 'proj',
      affects: ['x', 'y'],
      causedBy: ['e0'],
      supersedes: ['e-1'],
      participants: ['aman'],
      identifiers: ['xyne-1'],
      channelId: 'ch_1',
    };
    const { pages } = pageHitsOf(answer({ docId: 'a', body: 'b', generated: 'g', ...refs, embedText: 'e', nameKeys: ['a'], contentHash: 'h' }), plain, true);
    expect(pages[0]).toEqual({ docId: 'a', body: 'b', ...refs });
  });

  it('looks up the titles of referenced pages by docId or slug, two hits per id', () => {
    const r = buildPageTitles(['x', 'y'], P);
    expect(r.yql).toContain('and (docId contains @docId_0 or slug contains @slug_0 or docId contains @docId_1 or slug contains @slug_1)');
    expect(r.payload).toMatchObject({ hits: 4, 'presentation.summary': 'lean', docId_0: 'x', slug_1: 'y' });
    expect(() => buildPageTitles([], P)).toThrow(ClawVespaError);
    expect(pageRefOf({ docId: 'x', title: 'X', kind: 'tool', oneLiner: 'o', relevance: 1 })).toEqual({ docId: 'x', title: 'X', kind: 'tool' });
  });

  it('picks the closest chunks by vector, then by text', () => {
    const features = {
      chunk_vector: { type: 'tensor', cells: [{ address: { p: '2' }, value: 0.9 }] },
      chunk_lexical: { cells: { '0': 0.1, '3': 2.5 } },
    };
    expect(pickChunks(features, 5, 2)).toEqual([2, 3]);
    expect(pickChunks({}, 5, 2)).toEqual([0, 1]);
    expect(pickChunks({}, 1, 2)).toEqual([0]);
  });

  it('answers a source hit with only its best chunks and their spans', () => {
    const [hit] = sourceHitsOf(
      answer({
        sourceId: 's_1',
        title: DEK,
        chunks: [DEK, DEK, `ENC:v1|k1|${'B'.repeat(44)}`],
        chunkSpans: ['L1-5', 'L6-9', 'L10-12'],
        summaryfeatures: { chunk_lexical: { '2': 1 } },
      }),
      { ...pagePolicy, source: 'brain_source' },
    );
    expect(hit).toEqual({
      relevance: 0.5,
      sourceId: 's_1',
      title: DEK,
      chunks: [
        { text: `ENC:v1|k1|${'B'.repeat(44)}`, span: 'L10-12' },
        { text: DEK, span: 'L1-5' },
      ],
    });
  });

  it('reads the chunks covering a line range, at most 400 lines', () => {
    const raw = answer({ sourceId: 's_1', synopsis: 'What the call decided.', chunks: ['a', 'b', 'b2', 'c'], chunkSpans: ['L1-300', 'L301-600', 'L301-600', 'L601-900'] });
    const plain = { ...pagePolicy, source: 'brain_source', encrypted: false };
    const first = sourceReadOf(raw, {}, plain)!;
    expect(first.source).toEqual({ sourceId: 's_1', synopsis: 'What the call decided.' });
    expect([first.from, first.to, first.total]).toEqual([1, 400, 900]);
    expect(first.chunks.map((c) => c.text)).toEqual(['a', 'b', 'b2']);
    const tail = sourceReadOf(raw, { from: 700, to: 5000 }, plain)!;
    expect([tail.from, tail.to]).toEqual([700, 900]);
    expect(tail.chunks).toEqual([{ text: 'c', span: 'L601-900' }]);
    expect(sourceReadOf(answer(), {}, plain)).toBeNull();
  });

  it('lists folders by docId', () => {
    const folders = foldersOf(answer({ docId: 'fd_1', name: DEK, path: DEK, parentId: '', ancestorIds: [] }), { ...pagePolicy, source: 'brain_folder' });
    expect(folders).toEqual([{ folderId: 'fd_1', name: DEK, path: DEK, parentId: '', ancestorIds: [] }]);
  });

  it('answers a Vespa error as a 502', () => {
    expect(() => pageHitsOf({ root: { errors: [{ message: 'boom' }] } }, pagePolicy)).toThrow(ClawVespaError);
  });
});

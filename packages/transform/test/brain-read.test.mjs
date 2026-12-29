// The transformer reads Brain files with this package's copy of @xyne/brain-core's reading code (src/utils/brain). The
// backend and Claw's tools read the same files with brain-core: these tests run both on the same files. brain-core is
// imported by its path, for the tests only: it is no dependency of this package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../brain-core/dist/index.js';
import { packExtract } from '../dist/utils/brain/answer.js';
import { BRAIN_EXTRACT_PROFILES, brainExtract, ROW_LIMITS } from '../dist/utils/brain/extract.js';
import { EVENT_KINDS, PAGE_TYPES, STATES, THING_KINDS } from '../dist/utils/brain/page.js';
import { toText } from '../dist/utils/brain/source.js';
import { TASK_STATES } from '../dist/utils/brain/task.js';
import { runExtractors, setBrainHashKey } from '../dist/index.js';

setBrainHashKey('0a'.repeat(32));
core.setBrainHashKey('0a'.repeat(32));

/** @typedef {[profile: string, fileName: string, text: string]} File */

const S1 = 's_0123456789ab';
const S2 = 's_ba9876543210';
const ONE_LINER = 'The team decided to move brain search from Postgres to Vespa for speed';

/** A page's text. `fields` are its frontmatter lines, over the ones every page has. */
function page(slug, fields, body = `It moved to [Vespa][1][^1].\n\n[1]: [[vespa|Vespa]]\n[^1]: ${S1} · 2026-12-07\n`) {
  const all = { slug, title: 'Moved brain search to Vespa', oneLiner: ONE_LINER, ...fields };
  return `---\n${Object.entries(all).map(([name, value]) => `${name}: ${value}`).join('\n')}\n---\n${body}`;
}
const thing = (slug, fields = {}, body) => ['brain-thing', `${slug}.md`, page(slug, { type: 'thing', kind: 'tool', ...fields }, body)];
const event = (slug, fields = {}, body) => ['brain-event', `${slug}.md`, page(slug, { type: 'event', kind: 'decision', date: '2026-12-07', affects: '[vespa]', ...fields }, body)];
const task = (fields, history = [`- 2026-09-02 · committed · Asha took it on [${S1}]`]) => [
  'brain-task',
  't_0123456789ab.md',
  `---\n${Object.entries({ taskId: 't_0123456789ab', task: 'Fix the Acme login', owner: 'Asha K', for: 'Ravi', due: 'null', state: 'committed', track: 'acme-deal', ticket: 'XYNE-1', createdFrom: S1, updatedAt: '2026-09-02', ...fields }).map(([name, value]) => `${name}: ${value}`).join('\n')}\n---\n## History\n${history.join('\n')}\n`,
];
const source = (fileName, text) => ['brain-source', fileName, text];
const many = (count, item) => Array.from({ length: count }, (_, n) => item(n)).join('\n');
const both = (ours, theirs) => [...new Set([...ours, ...theirs])];

/** @type {File[]} */
const FILES = [
  // Every kind and state either copy knows.
  ...both(THING_KINDS, core.THING_KINDS).map((kind) => thing(`a-${kind}`, { kind, partOf: 'acme-deal', owner: 'Asha K', aliases: '[Ash, "Asha  K."]' })),
  ...both(EVENT_KINDS, core.EVENT_KINDS).map((kind) => event(`2026-12-07-${kind}`, { kind, participants: '[Asha K, asha-k, Ravi]', state: 'done' })),
  ...both(STATES, core.STATES).map((state) => event(`2026-12-07-is-${state}`, { kind: 'status', state })),
  ...both(TASK_STATES, core.TASK_STATES).map((state) => task({ state }, [`- 2026-09-02 · ${state} · Asha said so [${S1}]`])),
  // Names, dates and lists as people write them.
  event('2026-12-07-moved', { date: '2026-12-07T10:00:00Z', causedBy: '[2026-12-01-asked]', supersedes: '2026-11-01-old', participants: `[ "Zoë Müller", "आशा", "—", "${'x'.repeat(101)}", "zoë müller" ]`, identifiers: '[XYNE-1, xyne-1, API]' }),
  event('2026-12-07-words', { kind: 'status', state: 'blocked on Acme', date: 'when Asha says', affects: '[Acme deal, vespa]', updatedAt: 'soon' }),
  thing('vespa', { status: 'validated', updatedAt: '2026-12-07', url: 'https://docs.example/vespa', partOf: 'The Acme deal' }),
  // Text the rules find fault with (how many faults is part of the extract), and a generated block.
  thing('vespa', { title: 'Notes', oneLiner: 'Too short' }, `## Rollout (2026-09-04)\n\nSee [here][2], [[vespa]] and[^3].\n\n[1]: [[vespa|Vespa]]\n[1]: [[other|Other]]\n[^1]: ${S1} L10-24 · 2026-12-07\n[^1]: ${S2} · 2026-12-08\n[^2]: a call\n`),
  thing('vespa', { kind: 'product' }, `${'word '.repeat(300)}\n`),
  thing('vespa', {}, `${'word '.repeat(700)}[^1]\n\n[^1]: ${S1} · 2026-12-07\n`),
  thing('vespa', { kind: 'concept' }, `${'word '.repeat(1300)}\n`),
  thing('asha-k', { kind: 'person' }, `She runs it[^1].\n\n## Notes about Asha\n${'word '.repeat(1300)}\n\n[^1]: ${S1} · 2026-12-07\n`),
  thing('vespa', {}, `**Vespa** \`serves\` | search[^1].\n\n<!-- generated: do not edit -->\n## Timeline\n- old\n<!-- /generated -->\n\n[^1]: ${S1} – 2026-12-07\n`),
  // More than a row keeps.
  event('2026-12-07-big', { affects: `[${Array.from({ length: 205 }, (_, n) => `page-${n}`).join(', ')}]`, participants: `[${Array.from({ length: 205 }, (_, n) => `Person ${n}`).join(', ')}]` }),
  thing('vespa', {}, `${many(2005, (n) => `[Page ${n}][${n}][^${n}]`)}\n\n${many(2005, (n) => `[${n}]: [[page-${n}|Page]]\n[^${n}]: s_${String(n).padStart(12, '0')} · 2026-12-07`)}\n`),
  thing('asha-k', { kind: 'person', aliases: `[${Array.from({ length: 105 }, (_, n) => `Name ${n}`).join(', ')}]` }),
  // A stored page's file is named by its id; Windows line ends.
  ['brain-thing', 'p_0123456789abcdef0123.md', page('vespa', { type: 'thing', kind: 'tool' })],
  ['brain-thing', 'vespa.md', page('vespa', { type: 'thing', kind: 'tool' }).replace(/\n/g, '\r\n')],
  // Tasks: history out of order, and words where a fixed value goes.
  task({}, [`- 2026-09-09 · done · fixed [${S2}]`, `- 2026-09-02 · committed · took it on [${S1}]`, 'not a history line']),
  task({ due: '2026-10-01', track: 'null', ticket: 'the Acme one', createdFrom: 'a call', owner: 'null', updatedAt: 'soon' }, []),
  task({ due: 'after Acme signs', track: 'The Acme deal', state: 'asha' }, []),
  // Sources: headings, long sections, no title.
  source('acme-notes.md', `# Acme notes\n\nXYNE-17198 closes on Friday.\n\n## Risks\n\n### Login\n\n${many(900, (n) => `line ${n} of the login notes${n % 3 === 0 ? '\n' : ''}`)}\n\n## No blank lines\n${many(900, (n) => `line ${n}`)}\n\n## Next\nAsha calls.\n`),
  source('2026-12-07_call-notes.txt', `${'one long line '.repeat(500)}\n`),
  source('empty.md', ''),
  // As many sections as a source may have, under a long heading.
  source('sections.md', `# ${'x'.repeat(10_000)}\n${'## a\nw\n'.repeat(1999)}`),
  // Headers as they are written by hand, and older tasks with their long lines folded.
  thing('vespa', { title: '"Search: \\"Vespa\\""', aliases: "[the engine, 'Asha''s', \"a, b\",]", identifiers: '\n  - XYNE-1   # the ticket\n  - "x, y"', oneLiner: '>-\n  Vespa is the search engine\n  behind Spaces search and the brain index here', owner: '', url: 'https://docs.example/a#b' }),
  task({ task: '"Reproduce the failure that Mayank saw\n  on the Friday call: it happens when two\n  join at once"', owner: "it's Asha" }),
  // Files that aren't what they are asked for as.
  event('2026-12-07-x', { type: 'thing' }),
  thing('Not A Slug'),
  thing('vespa', { kind: 'gadget' }),
  ['brain-thing', 'notes.md', '---\ntitle: Deal notes\n---\nThe Acme deal closes in March.\n'],
  ['brain-thing', 'notes.md', '---\ntitle: [\n---\nThe Acme deal closes in March.\n'],
  thing('vespa', { title: '!Urgent Acme deal' }),
  thing('vespa', { title: 'Asked in Acme: why' }),
  task({ task: '{acme: 1}' }),
  ['brain-event', 'notes.md', 'no frontmatter'],
  ['brain-task', 'notes.md', 'no frontmatter'],
  task({ taskId: 'asha' }),
  // One section more than a source may have.
  source('sections.md', '## a\nw\n'.repeat(2001)),
];

/** What a call gives, or the message it fails with. */
function outcome(run) {
  try {
    return { gives: run() };
  } catch (err) {
    return { fails: err.message };
  }
}

test('the fixed words and limits are the ones of @xyne/brain-core', () => {
  assert.deepEqual([PAGE_TYPES, THING_KINDS, EVENT_KINDS, STATES, TASK_STATES], [core.PAGE_TYPES, core.THING_KINDS, core.EVENT_KINDS, core.STATES, core.TASK_STATES]);
  assert.deepEqual([BRAIN_EXTRACT_PROFILES, ROW_LIMITS], [core.BRAIN_EXTRACT_PROFILES, core.ROW_LIMITS]);
});

test('a Brain file is read as @xyne/brain-core reads it', () => {
  let read = 0;
  for (const [profile, fileName, text] of FILES) {
    const ours = outcome(() => brainExtract(profile, fileName, text));
    assert.deepEqual(ours, outcome(() => core.brainExtract(profile, fileName, text)), `${profile} ${fileName}: ${text.slice(0, 120)}`);
    if ('gives' in ours) read += 1;
  }
  // The refused files at the end of the list, and no other.
  assert.equal(FILES.length - read, 12);
});

test("a file's bytes become the text @xyne/brain-core makes of them", () => {
  const bytes = (text) => new TextEncoder().encode(text);
  for (const [name, content] of [['a.md', bytes('\uFEFFone\r\ntwo\rthree')], ['a.TXT', bytes('plain')], ['a.markdown', bytes('# आशा')], ['a.text', bytes('')], ['a.pdf', bytes('%PDF')], ['a', bytes('x')], ['a.md', new Uint8Array([65, 0, 66])], ['a.md', new Uint8Array([0xff, 0xfe])]]) {
    assert.deepEqual(toText(name, content), core.toText(name, content), name);
  }
});

const PERSON = ['brain-thing', 'asha-k.md', `---\nslug: asha-k\ntitle: Asha K\ntype: thing\nkind: person\naliases: [Ash]\npartOf: acme-deal\noneLiner: Asha runs the Acme deal and everything about it here\n---\nAsha runs [Acme][1][^1].\n\n[1]: [[acme-deal|Acme deal]]\n[^1]: ${S1} · 2026-12-07\n`];
const EVENT = event('moved-to-vespa', { participants: '[Asha K]' });
const SAMPLES = [EVENT, PERSON, task({}), source('acme-notes.md', '# Acme notes\n\nAsha said the deal closes on Friday.\n')];

test('a crafted file is read in time that grows with its size, not its square', () => {
  const N = 300_000;
  const files = [
    source('a.md', `#${' '.repeat(N)}x\u2028y`),
    source('a.md', `# ${'# '.repeat(N / 2)}`),
    thing('vespa', {}, `a${'\n'.repeat(N)}x`),
    thing('vespa', {}, '['.repeat(N)),
    thing('vespa', {}, '<a'.repeat(N / 2)),
    thing('vespa', {}, '<!-- generated: do not edit -->\n'.repeat(N / 32)),
  ];
  for (const [profile, fileName, text] of files) {
    for (const read of [brainExtract, core.brainExtract]) {
      const start = performance.now();
      outcome(() => read(profile, fileName, text));
      assert.ok(performance.now() - start < 1500, `${profile} ${JSON.stringify(text.slice(0, 40))}`);
    }
  }
});

test("an answer has all its text in chunks, and nothing of the file's words beside them", () => {
  for (const [profile, fileName, text] of SAMPLES) {
    const extract = brainExtract(profile, fileName, text);
    const answer = JSON.parse(JSON.stringify(packExtract(profile, extract)));
    assert.ok(!/asha|acme|ravi|vespa|postgres|friday|login/i.test(JSON.stringify(answer.brain)), profile);
    assert.ok(answer.chunks.length > 0, profile);
    // As the backend reads it: only chunks changed (encrypted), each field gets its own text again.
    const { chunks, plain, sealed } = core.unpackExtract({ ...answer, chunks: answer.chunks.map((chunk) => `<${chunk}>`) });
    const lock = (value) => (Array.isArray(value) ? value.map((v) => `<${v}>`) : `<${value}>`);
    assert.deepEqual(chunks, extract.chunks.map((chunk) => `<${chunk}>`));
    assert.deepEqual(plain, extract.brain.plain);
    assert.deepEqual(sealed, Object.fromEntries(Object.entries(extract.brain.sealed).flatMap(([name, value]) => (value === null ? [] : [[name, lock(value)]]))));
  }
});

test("a request's names get the digests a file's extract has", () => {
  const facts = (text) => runExtractors(text, ['nameDigests', 'brainRefs', 'brainTaskDigest']);
  assert.deepEqual(facts('Asha K\nasha-k\n--\nZoë  Müller').nameDigests, [core.nameDigest('asha k'), core.nameDigest('zoë müller')]);
  const id = `p_${'0a'.repeat(10)}`;
  assert.deepEqual(facts(`vespa\n${id}\nt_0123456789ab\nThe Acme deal`).brainRefs, [core.pageDigest('vespa'), id, 't_0123456789ab', '']);
  // The same task of the same source gets the same id, however it is spelled.
  const task = (source, text) => facts(`${source}\n${text}`).brainTaskDigest;
  assert.equal(task(S1, 'Fix the admit button'), task(S1, 'fix the  admit-button'));
  assert.notEqual(task(S1, 'Fix the admit button'), task(S2, 'Fix the admit button'));
  assert.equal(task('a call', 'Fix it'), null);
  assert.deepEqual(facts(''), { nameDigests: [], brainRefs: [], brainTaskDigest: null });
});

test('a readable half with anything but ids, digests, dates and fixed words is refused, never quoted', () => {
  const D = core.pageDigest('x');
  const bad = {
    'brain-thing': [{ digest: 'asha-k' }, { type: 'Asha' }, { kind: 'asha' }, { date: 'when Asha says' }, { partOf: 'acme-deal' }, { affects: [D, 'acme-deal'] }, { people: ['Asha K'] }, { ownerDigest: 'Asha K' }, { links: { 1: 'acme-deal' } }, { links: { asha: D } }, { links: null }, { state: 'blocked on Acme' }, { status: 'asha' }, { updatedAt: 'Asha' }, { footnotes: [{ sourceId: S1, span: '', date: '2026-12-07', note: 'Asha' }] }, { footnotes: [{ sourceId: S1, span: 'Acme', date: '2026-12-07' }] }, { sourceIds: ['asha'] }, { problems: 'Asha' }, { people: Array(ROW_LIMITS.participants + 1).fill(D) }, { slug: 'asha-k' }, { asha: 1 }, { kind: undefined }],
    'brain-task': [{ taskId: 'asha' }, { ownerDigest: 'Asha K' }, { forDigest: 'Ravi' }, { due: 'after Acme signs' }, { state: 'asha' }, { track: 'acme-deal' }, { ticket: 'the Acme one' }, { createdFrom: 'asha' }, { sourceIds: ['asha'] }, { owner: 'Asha K' }],
    'brain-source': [{ chunkSpans: ['Asha'] }, { contentHash: D }],
  };
  for (const [profile, fileName, text] of SAMPLES) {
    for (const over of bad[profile] ?? []) {
      const extract = brainExtract(profile, fileName, text);
      Object.assign(extract.brain.plain, over);
      assert.throws(() => packExtract(profile, extract), (err) => /is refused/.test(err.message) && !/asha|acme|ravi/i.test(err.message), `${profile} ${JSON.stringify(over)}`);
    }
  }
  // One kind of file's answer never passes for another's.
  assert.throws(() => packExtract('brain-task', brainExtract(...EVENT)), /is refused/);
});

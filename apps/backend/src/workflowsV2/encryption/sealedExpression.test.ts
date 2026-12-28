jest.mock(
  '@xyne/workflow-sdk',
  () => {
    // The SDK's own jsonata: the backend does not depend on it.
    const fs = jest.requireActual('fs');
    const sdk = fs.realpathSync(`${process.cwd()}/node_modules/@xyne/workflow-sdk`);
    const jsonata = jest.requireActual(require.resolve('jsonata', { paths: [sdk] }));
    return {
      EXPRESSION_ROOTS: ['trigger', 'workflow', 'execution', 'steps', 'vars'],
      expressionAst: (source: string) => {
        try {
          return jsonata(source).ast();
        } catch {
          return null;
        }
      },
    };
  },
  { virtual: true }
);

import { expressionReads, sealedPaths, sealedValueRead } from './sealedExpression';

const CT = 'ENC:v1|dekA|c2VhbGVk';
const input = {
  trigger: {
    id: 't1',
    count: 3,
    title: CT,
    ticket: { id: 'x', description: CT },
    items: [{ name: CT, price: 2 }],
  },
  steps: { s1: { output: { status: 200, body: { note: CT } } } },
  vars: {},
};
const sealed = sealedPaths(input, (value) => value.startsWith('ENC:'));
const read = (source: string): string | null => {
  const reads = expressionReads(source);
  if (!reads) throw new Error(`does not compile: ${source}`);
  return sealedValueRead(reads, sealed);
};

describe('expressionReads', () => {
  it('lists the sealed values by key path, array positions left out', () => {
    expect(sealed.map((path) => path.join('.'))).toEqual([
      'trigger.title',
      'trigger.ticket.description',
      'trigger.items.name',
      'steps.s1.output.body.note',
    ]);
  });

  it('lets a plain path carry a sealed value along', () => {
    expect(read('trigger.title')).toBeNull();
    expect(read('steps.s1.output.body.note')).toBeNull();
  });

  it('lets an expression on plain values run', () => {
    expect(read('trigger.count + 1')).toBeNull();
    expect(read('$uppercase(trigger.id)')).toBeNull();
    expect(read('steps.s1.output.status = 200')).toBeNull();
    expect(read('trigger.ticket.id & "-" & trigger.id')).toBeNull();
    expect(read('$sum(trigger.items.price)')).toBeNull();
  });

  it.each([
    ['a function on sealed text', '$uppercase(trigger.title)', 'trigger.title'],
    ['a comparison with sealed text', 'trigger.title = "refund"', 'trigger.title'],
    ['text joined to sealed text', '"Re: " & trigger.title', 'trigger.title'],
    [
      'a value holding sealed text, read whole',
      '$string(trigger.ticket)',
      'trigger.ticket.description',
    ],
    [
      'a value bound to a name',
      '($t := trigger.ticket; $t.description)',
      'trigger.ticket.description',
    ],
    [
      'an object built from a sealed value',
      '{"a": steps.s1.output.body}',
      'steps.s1.output.body.note',
    ],
    ['a field read inside a filter', 'trigger.items[name = "x"].price', 'trigger.items.name'],
    ['every field', 'trigger.*', 'trigger.title'],
    ['every value below', '**.note', 'trigger.title'],
    ['the whole input', '$string($$)', 'trigger.title'],
  ])('refuses %s', (_what, source, path) => {
    expect(read(source)).toBe(path);
  });

  it('reads nothing when no value is sealed', () => {
    const reads = expressionReads('$uppercase(trigger.title)');
    expect(reads && sealedValueRead(reads, [])).toBeNull();
  });

  it('answers null for an expression that does not compile', () => {
    expect(expressionReads('trigger.(')).toBeNull();
  });
});

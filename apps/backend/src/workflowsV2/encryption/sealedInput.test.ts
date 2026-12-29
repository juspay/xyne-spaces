// The SDK's variableRef (the inner schema, or a `{{ref}}` / `{% expr %}` string), and the resolver
// embeddedSealed.ts extends.
jest.mock(
  '@xyne/workflow-sdk',
  () => {
    const { z } = jest.requireActual('zod/v3');
    return {
      variableRef: (inner: unknown) =>
        z.union([inner, z.string().regex(/^(\{\{.*\}\}|\{%.*%\})$/s)]),
      VariableResolver: class {},
    };
  },
  { virtual: true }
);
const composeSafe = jest.fn();
jest.mock('@/services/encryption/unreadableBuilder', () => ({
  composeSafe: (...args: unknown[]) => composeSafe(...args),
}));
// The worker's lane: plain text is sealed through transform-request there (never batch-encrypt).
jest.mock('@/config/env', () => ({ config: { enc: {}, workflows: {} } }));
jest.mock('@/services/encryption/provider', () => ({ getEncryptionProvider: jest.fn() }));
// The package root is ESM, which jest does not load: its ciphertext checks as @xyne/shared reads them
// (field-decrypt.ts: a base64 tail of at least 40 characters, the IV and tag; a transit key is `tk-…`).
jest.mock('@xyne/shared', () => {
  const isCiphertextValue = (value: unknown): value is string =>
    typeof value === 'string' &&
    (/^ENC:v\d+\|[A-Za-z0-9_-]+\|([A-Za-z0-9+/]+={0,2})$/.exec(value)?.[1]?.length ?? 0) >= 40;
  return {
    isCiphertextValue,
    isTransitCiphertextValue: (value: unknown) =>
      isCiphertextValue(value) && value.split('|')[1].startsWith('tk-'),
  };
});
const sealWorkspaceText = jest.fn();
jest.mock('./workflowTransit', () => ({
  ...jest.requireActual('./workflowTransit'),
  sealWorkspaceText: (...args: unknown[]) => sealWorkspaceText(...args),
}));

import { UnreadableString, openForEncryptionService, workflowTextTemplate } from '@xyne/spec';
import { sealedText, sealedTextField } from './sealedInput';

/** Storage ciphertext as the service writes it: IV and tag (28 bytes), then the text. */
const sealedAs = (text: string, key = 'dekA') =>
  `ENC:v1|${key}|${Buffer.concat([Buffer.alloc(28), Buffer.from(text)]).toString('base64')}`;
const CT = sealedAs('sealed');
const MSG = sealedAs('msg');
const opts = { workspaceId: 'ws1', field: 'content' };

beforeEach(() => {
  composeSafe.mockReset();
  sealWorkspaceText.mockReset();
  sealWorkspaceText.mockImplementation(async (text: string) => text);
});

describe('sealedText', () => {
  it('wraps stored ciphertext without reading it', async () => {
    const out = await sealedText(CT, opts);
    expect(out).toBeInstanceOf(UnreadableString);
    expect(openForEncryptionService(out as UnreadableString)).toBe(CT);
    expect(composeSafe).not.toHaveBeenCalled();
  });

  it('seals plain text (a definition saved before sealing) on the worker lane, trimmed when asked', async () => {
    const sealed = UnreadableString.make(sealedAs('plain'));
    sealWorkspaceText.mockResolvedValue(sealed);
    await expect(sealedText('  Deploy done ', { ...opts, trim: true })).resolves.toBe(sealed);
    expect(sealWorkspaceText).toHaveBeenCalledWith('Deploy done', 'ws1');
    expect(composeSafe).not.toHaveBeenCalled();
  });

  it('keeps empty text as it is: nothing to seal', async () => {
    await expect(sealedText('   ', { ...opts, trim: true })).resolves.toBe('');
    expect(sealWorkspaceText).not.toHaveBeenCalled();
  });

  it('passes an UnreadableString through', async () => {
    const box = UnreadableString.make(CT);
    await expect(sealedText(box, opts)).resolves.toBe(box);
  });

  it('builds { template, values } in the encryption service: sealed values stay sealed, plain ones become text', async () => {
    const built = UnreadableString.make(sealedAs('built'));
    composeSafe.mockResolvedValue({ unchanged: false, value: built });
    const out = await sealedText(
      {
        template: CT,
        values: {
          'trigger.ticket.title': 'Login',
          'steps.s1.content': MSG,
          n: 3,
          o: { a: 1 },
          z: null,
        },
      },
      opts
    );
    expect(out).toBe(built);
    const [request, options] = composeSafe.mock.calls[0];
    expect(options).toEqual({ workspaceId: 'ws1' });
    expect(request.template).toBe(workflowTextTemplate);
    expect(openForEncryptionService(request.inputs.template)).toBe(CT);
    const values = Object.fromEntries(
      request.inputs.values.map((v: { name: string; value: unknown }) => [
        v.name,
        v.value instanceof UnreadableString ? `box:${openForEncryptionService(v.value)}` : v.value,
      ])
    );
    expect(values).toEqual({
      'trigger.ticket.title': 'Login',
      'steps.s1.content': `box:${MSG}`,
      n: '3',
      o: '{"a":1}',
      z: null,
    });
  });

  it('refuses anything else', async () => {
    await expect(sealedText(42, opts)).rejects.toThrow(/content: expected text/);
    await expect(sealedText({ template: '', values: {} }, opts)).rejects.toThrow(/expected text/);
  });

  it('does not treat transit ciphertext as stored ciphertext', async () => {
    const transit = sealedAs('x', 'tk-1');
    await expect(sealedText(transit, opts)).resolves.toBe(transit);
    expect(sealWorkspaceText).toHaveBeenCalledWith(transit, 'ws1');
  });
});

describe('sealedTextField', () => {
  const field = sealedTextField();
  it('accepts text, a ref, and { template, values }', () => {
    expect(field.safeParse('hi').success).toBe(true);
    expect(field.safeParse('{{trigger.x}}').success).toBe(true);
    expect(field.safeParse({ template: CT, values: { a: '{{trigger.a}}' } }).success).toBe(true);
    expect(field.safeParse('').success).toBe(false);
    expect(field.safeParse({ template: CT }).success).toBe(false);
  });
});

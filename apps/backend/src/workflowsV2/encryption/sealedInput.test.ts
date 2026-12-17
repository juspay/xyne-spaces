// The SDK's variableRef: the inner schema, or a `{{ref}}` / `{% expr %}` string.
jest.mock(
  '@xyne/workflow-sdk',
  () => {
    const { z } = jest.requireActual('zod/v3');
    return { variableRef: (inner: unknown) => z.union([inner, z.string().regex(/^(\{\{.*\}\}|\{%.*%\})$/s)]) };
  },
  { virtual: true },
);
const composeSafe = jest.fn();
jest.mock('@/services/encryption/sealedBuilder', () => ({ composeSafe: (...args: unknown[]) => composeSafe(...args) }));
// The worker's lane: plain text is sealed through transform-request there (never batch-encrypt).
const sealWorkspaceText = jest.fn();
jest.mock('./workflowTransit', () => ({ sealWorkspaceText: (...args: unknown[]) => sealWorkspaceText(...args) }));

import { UnreadableString, openForEncryptionService, workflowTextTemplate } from '@xyne/spec';
import { sealedText, sealedTextField } from './sealedInput';

const CT = 'ENC:v1|dekA|c2VhbGVk';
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
    const sealed = UnreadableString.make('ENC:v1|dekA|cGxhaW4=');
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
    const built = UnreadableString.make('ENC:v1|dekA|YnVpbHQ=');
    composeSafe.mockResolvedValue({ unchanged: false, value: built });
    const out = await sealedText(
      { template: CT, values: { 'trigger.ticket.title': 'Login', 'steps.s1.content': 'ENC:v1|dekA|bXNn', n: 3, o: { a: 1 }, z: null } },
      opts,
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
      ]),
    );
    expect(values).toEqual({
      'trigger.ticket.title': 'Login',
      'steps.s1.content': 'box:ENC:v1|dekA|bXNn',
      n: '3',
      o: '{"a":1}',
      z: null,
    });
  });

  it('refuses anything else', async () => {
    await expect(sealedText(42, opts)).rejects.toThrow(/content: expected text/);
    await expect(sealedText({ template: '' , values: {} }, opts)).rejects.toThrow(/expected text/);
  });

  it('does not treat transit ciphertext as stored ciphertext', async () => {
    await expect(sealedText('ENC:v1|tk-1|abc', opts)).resolves.toBe('ENC:v1|tk-1|abc');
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

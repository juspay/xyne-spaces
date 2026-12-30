import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { normalizeLogFields } from '@/src/observability/logging/normalizeLogFields';
import { readErrorField } from '@/src/observability/zero/zeroLogFields';
import { ServerWordedError } from '@/src/services/http/request-errors';

const logged = (error: unknown): Record<string, unknown> =>
  normalizeLogFields({ error })['error'] as Record<string, unknown>;

describe('errors in logs', () => {
  it('leaves out what the server said, also from the stack and a cause', () => {
    const said = 'priya@example.com was removed\n    at Acme Corp (https://acme.test)';
    const error = new ServerWordedError(said, 403);
    const fields = logged(new Error('Sign in failed', { cause: error }));

    assert.equal(error.message, said);
    assert.equal(fields['message'], 'Sign in failed');
    assert.doesNotMatch(JSON.stringify(fields), /priya|acme/i);
    const cause = fields['cause'] as Record<string, unknown>;
    assert.equal(cause['name'], 'ServerWordedError');
    assert.equal(cause['statusCode'], 403);
    assert.match(String(cause['stack']), /\n\s+at .*serverWordedErrors\.test/);
  });

  it("keeps the app's own text and the native code", () => {
    const fields = logged(Object.assign(new Error('No key'), { code: 'E_KEYSTORE' }));
    assert.equal(fields['message'], 'No key');
    assert.equal(fields['code'], 'E_KEYSTORE');
    assert.equal(logged(Object.assign(new Error('x'), { code: 'free text' }))['code'], undefined);
  });

  it('masks the names a Zero error quotes', () => {
    const masked = (error: string): unknown => readErrorField({ error });
    assert.equal(masked("Board with name 'Bob's plan' exists"), 'Board with name […] exists');
    assert.equal(masked('Stage "Secret" not found'), 'Stage […] not found');
    assert.equal(
      masked("You can't edit a board that isn't yours"),
      "You can't edit a board that isn't yours",
    );
  });
});

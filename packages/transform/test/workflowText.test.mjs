import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runComposeTemplate } from '../dist/index.js';

const run = (template, values) => runComposeTemplate('workflowText', { template, values });

describe('workflowText', () => {
  it('puts each value in for its {{name}}, keeping the text around it', async () => {
    assert.equal(
      await run('Hi {{trigger.ticket.title}}, see {{ steps.s1.content }}!', [
        { name: 'trigger.ticket.title', value: 'Login broken' },
        { name: 'steps.s1.content', value: 'the logs' },
      ]),
      'Hi Login broken, see the logs!',
    );
  });

  it('leaves no placeholder behind: a name without a value, or with null, is empty', async () => {
    assert.equal(await run('a{{missing}}b{{nul}}c', [{ name: 'nul', value: null }]), 'abc');
  });

  it('uses the first value when a name is listed twice, and repeats it for each placeholder', async () => {
    assert.equal(await run('{{x}}-{{x}}', [{ name: 'x', value: '1' }, { name: 'x', value: '2' }]), '1-1');
  });

  it('keeps text that only looks like a placeholder', async () => {
    assert.equal(await run('{{}} {{ }} { {x} }', [{ name: 'x', value: 'v' }]), '{{}} {{ }} { {x} }');
  });

  it('does not treat a value as a template: a placeholder in a value stays as text', async () => {
    assert.equal(await run('{{a}}', [{ name: 'a', value: '{{b}}' }, { name: 'b', value: 'nope' }]), '{{b}}');
  });

  it('is plain text with no placeholders', async () => {
    assert.equal(await run('Deploy done', []), 'Deploy done');
  });
});

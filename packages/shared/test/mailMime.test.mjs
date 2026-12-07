import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output (see agentCardFlowSchema.test.mjs). Run via `pnpm --filter @xyne/shared test`.
import { buildMailMime } from '../dist/utils/mailMime.js';

const base = {
  from: 'Sender <sender@example.com>',
  to: ['to@example.com'],
  subject: 'Hello',
  html: '<p>Hi</p>',
  boundaryKey: 'abc123',
  messageId: '00000000-0000-4000-8000-000000000000',
  date: 0,
};

/** The header lines of a built message (up to the first blank line). */
const headerLines = (input) => buildMailMime(input).split('\r\n\r\n')[0].split('\r\n');
const names = (lines) => lines.filter((line) => !/^[ \t]/.test(line)).map((line) => line.split(':')[0]);

const attack = (field) => `Hi\r\n${field}: attacker@example.com`;

test('a line break in a header value never starts a header of its own', () => {
  const cases = {
    subject: { subject: attack('Bcc') },
    from: { from: `Sender${attack('Bcc')} <sender@example.com>` },
    to: { to: [`to@example.com${attack('Bcc')}`] },
    cc: { cc: [`cc@example.com${attack('Bcc')}`] },
    replyTo: { replyTo: `reply@example.com${attack('Bcc')}` },
    inReplyTo: { inReplyTo: `<id@example.com>${attack('Bcc')}` },
    references: { references: `<id@example.com>${attack('Bcc')}` },
    bareCr: { subject: 'Hi\rBcc: attacker@example.com' },
    bareLf: { subject: 'Hi\nBcc: attacker@example.com' },
  };
  for (const [label, override] of Object.entries(cases)) {
    const lines = headerLines({ ...base, ...override });
    assert.ok(!names(lines).includes('Bcc'), `${label}: an injected Bcc header`);
  }
});

test('a subject with a line break is written on one line, as nodemailer does', () => {
  const lines = headerLines({ ...base, subject: 'Hi\r\nBcc: attacker@example.com' });
  assert.ok(lines.includes('Subject: Hi Bcc: attacker@example.com'));
});

test('a line break in an attachment content type or cid never starts a header', () => {
  const lines = headerLines({
    ...base,
    attachments: [
      { name: 'a.txt', contentType: 'text/plain\r\nBcc: attacker@example.com', content: { text: 'x' } },
      { name: 'b.png', contentType: 'image/png', content: { base64: 'AA==' }, cid: 'c1\r\nBcc: attacker@example.com' },
    ],
  });
  assert.ok(!names(lines).includes('Bcc'));
  const message = buildMailMime({
    ...base,
    attachments: [
      { name: 'a.txt', contentType: 'text/plain\r\nBcc: attacker@example.com', content: { text: 'x' } },
      { name: 'b.png', contentType: 'image/png', content: { base64: 'AA==' }, cid: 'c1\r\nBcc: attacker@example.com' },
    ],
  });
  assert.ok(!/\r\nBcc:/.test(message));
});

test('a plain message is unchanged', () => {
  const lines = headerLines(base);
  assert.ok(lines.includes('Subject: Hello'));
  assert.ok(lines.includes('From: Sender <sender@example.com>'));
});

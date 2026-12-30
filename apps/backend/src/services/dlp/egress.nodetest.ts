// Outbound DLP on the direct path (DLP spec sections 11.3 and 11.5): placeholders by default,
// real values only for a customer reply whose channel owns the token, placeholders when the DLP
// service is down. Run: npx tsx --env-file=.env.local --test --test-force-exit <this file>
// A stand-in DLP service is started on a local port; nothing here touches a database.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { config } from '@/config/env';
import { applyDlpForEgress, applyDlpToBody } from './egress';

/** A token created in a message; the stub below treats `msg_9` as a row of conversation `conv_9`. */
const token = (channel: string, fill: string) => `dlp1.PHONE.message.${channel}.${fill.repeat(22)}.${fill.repeat(43)}`;
const MINE = token('msg_9', 'a');
const OTHER = token('msg_2', 'b');
const span = (t: string) => `<span data-dlp-token="${t}" data-dlp-type="PHONE">[PHONE]</span>`;

let dlp: Server;
let status = 200;
const seen: Array<{ url?: string; body: { workspaceId: string; tokens: string[]; conversationId: string; piiTypes?: string[] } }> = [];
const saved = { ...config.dlp };

before(async () => {
  dlp = createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => (raw += chunk));
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push({ url: req.url, body });
      res.writeHead(status, { 'content-type': 'application/json' });
      // Like the real service: a value only for a token created in the conversation asked for.
      res.end(
        JSON.stringify({
          results: body.tokens.map((t: string) =>
            body.conversationId === 'conv_9' && t.includes('.message.msg_9.') ? { token: t, piiType: 'PHONE', value: '<98765>' } : { token: t, error: 'origin_mismatch' },
          ),
        }),
      );
    });
  });
  await new Promise<void>(resolve => dlp.listen(0, resolve));
  Object.assign(config.dlp, { serviceUrl: `http://127.0.0.1:${(dlp.address() as AddressInfo).port}`, s2sKey: 'k' });
});
after(() => {
  Object.assign(config.dlp, saved);
  dlp.close();
});

describe('outbound DLP, direct path', () => {
  it('placeholder mode: no token string leaves and the DLP service is not asked', async () => {
    seen.length = 0;
    const out = await applyDlpForEgress(`call ${span(MINE)} or ⟦${OTHER}⟧, card ⟦dlp1-redacted.CARD.1234⟧`, { workspaceId: 'ws_1', mode: 'placeholder' });
    assert.deepEqual(out, { text: 'call [PHONE] or [PHONE], card [CARD ending 1234]', restored: 0, placeholders: 3, degraded: false });
    assert.equal(seen.length, 0);
  });

  it('restore mode: a token of the same conversation gets its value, another conversation\'s a placeholder', async () => {
    seen.length = 0;
    const out = await applyDlpToBody(
      { subject: `Re: ⟦${MINE}⟧`, html: `<p>${span(MINE)} / ${span(OTHER)}</p>`, to: ['a@b.c'] },
      { workspaceId: 'ws_1', mode: 'restore', conversationId: 'conv_9', piiTypes: ['PHONE'] },
    );
    assert.deepEqual(out.body, { subject: 'Re: <98765>', html: '<p>&lt;98765&gt; / [PHONE]</p>', to: ['a@b.c'] });
    assert.deepEqual({ restored: out.restored, placeholders: out.placeholders, degraded: out.degraded }, { restored: 2, placeholders: 1, degraded: false });
    assert.equal(seen.length, 1, 'one lookup for the whole body');
    assert.deepEqual(seen[0], { url: '/v1/detokenize', body: { workspaceId: 'ws_1', tokens: [MINE, OTHER], conversationId: 'conv_9', piiTypes: ['PHONE'] } });
  });

  it('restore mode with the DLP service down: placeholders, degraded, and no error', async () => {
    status = 500;
    try {
      const out = await applyDlpForEgress(`⟦${MINE}⟧`, { workspaceId: 'ws_1', mode: 'restore', conversationId: 'conv_9', piiTypes: ['PHONE'] });
      assert.deepEqual(out, { text: '[PHONE]', restored: 0, placeholders: 1, degraded: true });
    } finally {
      status = 200;
    }
  });

  it('text without a token is returned as it is', async () => {
    seen.length = 0;
    const body = { a: 'plain', n: 3 };
    const out = await applyDlpToBody(body, { workspaceId: 'ws_1', mode: 'restore', conversationId: 'conv_9', piiTypes: ['PHONE'] });
    assert.equal(out.body, body);
    assert.equal(seen.length, 0);
  });
  it('a restore that names no PII types asks for nothing: every token goes out as a placeholder', async () => {
    seen.length = 0;
    for (const piiTypes of [undefined, []]) {
      const out = await applyDlpForEgress(`⟦${MINE}⟧`, { workspaceId: 'ws_1', mode: 'restore', conversationId: 'conv_9', ...(piiTypes && { piiTypes }) });
      assert.equal(out.text, '[PHONE]');
      assert.equal(out.restored, 0);
    }
    assert.equal(seen.length, 0);
  });
});

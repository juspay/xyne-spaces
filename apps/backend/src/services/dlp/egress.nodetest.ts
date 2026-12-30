// Outbound DLP on the direct path (DLP spec sections 11.3 and 11.5). The backend holds no value
// and calls no DLP service, so every token leaves as its placeholder; a restore that was asked
// for is reported as degraded. Real values are put in only by the encryption service.
// Run: npx tsx --env-file=.env.local --test --test-force-exit <this file>
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyDlpForEgress, applyDlpToBody } from './egress';

const token = (row: string, fill: string) => `dlp1.PHONE.message.${row}.${fill.repeat(22)}.${fill.repeat(43)}`;
const MINE = token('msg_9', 'a');
const OTHER = token('msg_2', 'b');
const span = (t: string) => `<span data-dlp-token="${t}" data-dlp-type="PHONE">[PHONE]</span>`;
const RESTORE = { workspaceId: 'ws_1', mode: 'restore' as const, conversationId: 'conv_9', piiTypes: ['PHONE'] };

describe('outbound DLP, direct path', () => {
  it('placeholder mode: no token string leaves', async () => {
    const out = await applyDlpForEgress(`call ${span(MINE)} or ⟦${OTHER}⟧, card ⟦dlp1-redacted.CARD.1234⟧`, { workspaceId: 'ws_1', mode: 'placeholder' });
    assert.deepEqual(out, { text: 'call [PHONE] or [PHONE], card [CARD ending 1234]', restored: 0, placeholders: 3, degraded: false });
  });

  it('restore mode: nothing is restored here; the tokens go out as placeholders and it is reported as degraded', async () => {
    const out = await applyDlpToBody({ subject: `Re: ⟦${MINE}⟧`, html: `<p>${span(MINE)} / ${span(OTHER)}</p>`, to: ['a@b.c'] }, RESTORE);
    assert.deepEqual(out.body, { subject: 'Re: [PHONE]', html: '<p>[PHONE] / [PHONE]</p>', to: ['a@b.c'] });
    assert.deepEqual({ restored: out.restored, placeholders: out.placeholders, degraded: out.degraded }, { restored: 0, placeholders: 3, degraded: true });
    assert.deepEqual(await applyDlpForEgress(`⟦${MINE}⟧`, RESTORE), { text: '[PHONE]', restored: 0, placeholders: 1, degraded: true });
  });

  it('text without a token is returned as it is, and is not degraded', async () => {
    const body = { a: 'plain', n: 3 };
    const out = await applyDlpToBody(body, RESTORE);
    assert.equal(out.body, body);
    assert.equal(out.degraded, false);
  });
});

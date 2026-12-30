import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDlpRedactedSpan,
  buildDlpRedactedText,
  buildDlpTextToken,
  buildDlpToken,
  buildDlpTokenSpan,
  containsDlpToken,
  dlpTokenId,
  findDlpTokens,
  parseDlpToken,
  rewriteDlpTokens,
  stripDlpTokens,
} from '../dist/utils/dlpTokens.js';

const RAND = 'Zr8Wq2LmT5vNx0AeQ4tL9w';
const MAC = 'k8Jd3fA9Lq2XwP0s7Hn4Bv6Cm1Zy5Rt8Ue2Io3Qa4Ws';
const MAC2 = 'm2PqA9Lq2XwP0s7Hn4Bv6Cm1Zy5Rt8Ue2Io3Qa4Wsk8';
const PAN = `dlp1.PAN.message.msg_9.${RAND}.${MAC}`;
const PHONE = `dlp1.PHONE.form_value.fv-1.${RAND}.${MAC2}`;

describe('parse and build', () => {
  it('round-trips a token and reads its origin row', () => {
    const parsed = parseDlpToken(PAN);
    assert.deepEqual(parsed, { token: PAN, type: 'PAN', originType: 'message', originId: 'msg_9', rand: RAND, mac: MAC });
    assert.equal(buildDlpToken(parsed), PAN);
    assert.equal(parseDlpToken(PHONE).originType, 'form_value');
    assert.equal(parseDlpToken(PHONE).originId, 'fv-1');
    assert.equal(dlpTokenId(PAN), MAC);
  });

  it('rejects malformed tokens', () => {
    const bad = [
      '',
      'dlp1.PAN.message.msg_9',
      PAN.replace('dlp1', 'dlp2'),
      PAN.replace('PAN', 'pan'),
      PAN.replace('.message.', '.canvas.'),
      PAN.replace('msg_9', 'msg.9'),
      PAN.replace('msg_9', ''),
      PAN.slice(0, -1),
      `${PAN}x`,
      ` ${PAN}`,
      PAN.replace(RAND, `${RAND}a`),
    ];
    for (const token of bad) assert.equal(parseDlpToken(token), null, token);
    assert.equal(parseDlpToken(undefined), null);
    assert.equal(dlpTokenId('nope'), '');
    assert.throws(() => buildDlpToken({ type: 'pan', originType: 'message', originId: 'c', rand: RAND, mac: MAC }));
    assert.throws(() => buildDlpTokenSpan('nope'));
    assert.throws(() => buildDlpRedactedSpan('12a4'));
  });

  it('builds both stored forms', () => {
    assert.equal(buildDlpTokenSpan(PAN), `<span data-dlp-token="${PAN}" data-dlp-type="PAN">[PAN]</span>`);
    assert.equal(buildDlpTextToken(PHONE), `⟦${PHONE}⟧`);
    assert.equal(buildDlpRedactedSpan('1234'), '<span data-dlp-redacted="CARD" data-dlp-last4="1234">[CARD ending 1234]</span>');
    assert.equal(buildDlpRedactedText('1234'), '⟦dlp1-redacted.CARD.1234⟧');
  });
});

describe('find', () => {
  it('finds both forms in order', () => {
    const text = `<p>a ${buildDlpTokenSpan(PAN)} b ${buildDlpTextToken(PHONE)}</p>`;
    const found = findDlpTokens(text);
    assert.deepEqual(found.map(f => [f.form, f.token]), [['html', PAN], ['text', PHONE]]);
    assert.equal(text.slice(found[0].start, found[0].end), buildDlpTokenSpan(PAN));
    assert.equal(text.slice(found[1].start, found[1].end), buildDlpTextToken(PHONE));
  });

  it('takes the whole element when the span has nested markup, other attributes or single quotes', () => {
    const nested = `<span class="x" data-dlp-type='PAN' data-dlp-token='${PAN}'><span><strong>[PAN]</strong></span></span>`;
    const text = `x${nested}y`;
    const found = findDlpTokens(text);
    assert.equal(found.length, 1);
    assert.equal(text.slice(found[0].start, found[0].end), nested);
    assert.equal(stripDlpTokens(text), 'x[PAN]y');
  });

  it('does not count a text token that sits inside a token span twice', () => {
    const text = `<span data-dlp-token="${PAN}" data-dlp-type="PAN">${buildDlpTextToken(PHONE)}</span>`;
    assert.deepEqual(findDlpTokens(text).map(f => f.token), [PAN]);
  });

  it('ignores malformed tokens and card markers', () => {
    assert.deepEqual(findDlpTokens('<span data-dlp-token="dlp1.PAN.nope" data-dlp-type="PAN">[PAN]</span>'), []);
    assert.deepEqual(findDlpTokens(`⟦${PAN.slice(0, -2)}⟧`), []);
    assert.deepEqual(findDlpTokens(`${PAN}`), []); // a bare string is not a stored form
    assert.deepEqual(findDlpTokens(buildDlpRedactedSpan('1234') + buildDlpRedactedText('1234')), []);
    assert.deepEqual(findDlpTokens('plain text'), []);
  });

  it('containsDlpToken is true for tokens only, not for card markers', () => {
    assert.equal(containsDlpToken(buildDlpTextToken(PAN)), true);
    assert.equal(containsDlpToken(buildDlpTokenSpan(PAN)), true);
    assert.equal(containsDlpToken(buildDlpRedactedText('1234')), false);
    assert.equal(containsDlpToken('dlp1.something'), false);
    assert.equal(containsDlpToken(null), false);
  });
});

describe('outbound rewrite', () => {
  const text = `<p>${buildDlpTokenSpan(PAN)} and ${buildDlpTextToken(PHONE)}, ${buildDlpRedactedSpan('4242')} ${buildDlpRedactedText('1111')}</p>`;

  it('strip writes placeholders and leaves no token string', () => {
    const out = stripDlpTokens(text);
    assert.equal(out, '<p>[PAN] and [PHONE], [CARD ending 4242] [CARD ending 1111]</p>');
    assert.equal(out.includes('dlp1'), false);
    assert.equal(stripDlpTokens('no tokens here'), 'no tokens here');
  });

  it('replace restores values that are given and placeholders for the rest', () => {
    const out = '<p>ABCDE1234F and [PHONE], [CARD ending 4242] [CARD ending 1111]</p>';
    assert.deepEqual(rewriteDlpTokens(text, new Map([[PAN, 'ABCDE1234F']])), { text: out, restored: 1, placeholders: 3 });
  });

  it('escapes a restored value for where it lands, not by the form of its token', () => {
    const evil = '<img src=x onerror="a()">&\'';
    const escaped = '&lt;img src=x onerror=&quot;a()&quot;&gt;&amp;&#39;';
    const values = new Map([[PAN, evil]]);
    const restore = (text, destination) => rewriteDlpTokens(text, values, destination).text;
    // told by the caller
    assert.equal(restore(buildDlpTextToken(PAN), 'html'), escaped);
    assert.equal(restore(buildDlpTokenSpan(PAN), 'html'), escaped);
    assert.equal(restore(buildDlpTextToken(PAN), 'text'), evil);
    // not told: text with a tag in it is HTML, so a bracket token inside HTML is escaped too
    assert.equal(restore(`<p>${buildDlpTextToken(PAN)}</p>`), `<p>${escaped}</p>`);
    assert.equal(restore(buildDlpTokenSpan(PAN)), escaped);
    assert.equal(restore(`Re: ${buildDlpTextToken(PAN)}`), `Re: ${evil}`);
  });

  it('no shape of a token is left: JSON-escaped and HTML-escaped spans, a bare token, a card marker without brackets', () => {
    const jsonEscaped = JSON.stringify({ html: buildDlpTokenSpan(PAN) });
    const htmlEscaped = buildDlpTokenSpan(PHONE).replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    for (const text of [jsonEscaped, htmlEscaped, `see ${PAN} here`, `x dlp1-redacted.CARD.4242 y`]) {
      const out = rewriteDlpTokens(text);
      assert.ok(!out.text.includes('dlp1'), out.text);
      assert.ok(out.placeholders >= 1);
    }
    assert.equal(stripDlpTokens(`see ${PAN} here`), 'see [PAN] here');
    assert.equal(stripDlpTokens('x dlp1-redacted.CARD.4242 y'), 'x [CARD ending 4242] y');
    // a restored value is never swept, even when it looks like part of a token
    assert.equal(rewriteDlpTokens(buildDlpTextToken(PAN), new Map([[PAN, 'dlp1.me@x.in']]), 'text').text, 'dlp1.me@x.in');
  });

  it('a token cut short at the end of the text is replaced, with or without the ellipsis of the cut', () => {
    const full = `call ${buildDlpTextToken(PHONE)}`;
    for (const cut of [12, 20, 40, full.length - 1]) {
      for (const tail of ['', '...', '…']) {
        const out = stripDlpTokens(full.slice(0, cut) + tail);
        assert.ok(!out.includes('dlp1'), `${cut}${tail}: ${out}`);
        // a token that lost only its closing bracket still names its type
        assert.ok(out.startsWith(cut === full.length - 1 ? 'call [PHONE]' : 'call [hidden]'), out);
      }
    }
    const span = `call ${buildDlpTokenSpan(PHONE)}`;
    assert.ok(!stripDlpTokens(span.slice(0, 60)).includes('dlp1'));
    // text that only mentions the prefix in the middle is left alone
    assert.equal(stripDlpTokens('the dlp1 format is versioned'), 'the dlp1 format is versioned');
  });

  it('a card marker without valid digits becomes [CARD]', () => {
    assert.equal(stripDlpTokens('<span data-dlp-redacted="CARD">x</span>'), '[CARD]');
  });

  it('an unclosed token span loses only its opening tag', () => {
    assert.equal(stripDlpTokens(`a<span data-dlp-token="${PAN}" data-dlp-type="PAN">tail`), 'a[PAN]tail');
  });
});

it('scanning stays linear on hostile input: many unclosed token spans, and many tokens of both forms', () => {
  const tok = (i) => `dlp1.PHONE.message.msg_9.${String(i).padStart(22, 'A')}.${'B'.repeat(43)}`;
  const unclosed = Array.from({ length: 20000 }, (_, i) => `<span data-dlp-token="${tok(i)}" data-dlp-type="PHONE">x`).join(' ');
  const mixed = Array.from({ length: 20000 }, (_, i) => `<span data-dlp-token="${tok(i)}" data-dlp-type="PHONE">[PHONE]</span> ⟦${tok(i)}⟧`).join(' ');
  const started = Date.now();
  assert.equal(findDlpTokens(unclosed).length, 20000);
  assert.equal(findDlpTokens(mixed).length, 40000);
  assert.ok(!stripDlpTokens(mixed).includes('dlp1.'));
  // Quadratic code took about 18 s for 16,000 unclosed spans; linear code takes a few dozen ms.
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
});

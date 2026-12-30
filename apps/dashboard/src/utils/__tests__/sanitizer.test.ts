// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { sanitizeHtmlString, withoutRemoteLoads, withoutStyleLoads } from '../sanitizer';

vi.mock('../../config', () => ({ API_BASE_URL: 'https://api.spaces.example/api' }));
vi.mock('../../services/claw/clawRequest', () => ({ CLAW_API_BASE: '/claw' }));

describe('sanitizeHtmlString', () => {
  it('sanitises children of an unwrapped disallowed tag', () => {
    const out = sanitizeHtmlString(
      '<section><img src="https://x.test/a.png" onerror="alert(1)"></section>',
    );
    expect(out).not.toContain('onerror');
  });

  it('keeps sanitising elements after the first disallowed tag', () => {
    const out = sanitizeHtmlString(
      '<font>t</font><p onclick="z()">p</p><a href="javascript:alert(1)">a</a>',
    );
    expect(out).not.toContain('onclick');
    expect(out).not.toContain('javascript:');
  });

  it('drops script and style elements with their content', () => {
    const out = sanitizeHtmlString('<p>ok</p><script>alert(1)</script><style>p{}</style>');
    expect(out).toContain('ok');
    expect(out).not.toContain('alert(1)');
    expect(out).not.toContain('p{}');
  });

  it('keeps allowed markup and text', () => {
    expect(sanitizeHtmlString('<p><strong>hi</strong> there</p>')).toBe(
      '<p><strong>hi</strong> there</p>',
    );
  });
});

describe('remote loads', () => {
  const remote = 'https://attacker.example/p.png?budget=48250';

  it('are not kept by sanitizeHtmlString, even in forged Slack content', () => {
    const out = sanitizeHtmlString(
      `<img src="${remote}" srcset="${remote} 2x"><blockquote data-slack="true" style="color: red; background: url(${remote})"><img src="${remote}"><p style="background-image:u\\72l(${remote})">t</p></blockquote>`,
    );
    expect(out).not.toContain('attacker');
    expect(out).toContain('color: red');
  });

  it('leaves our own images and custom emojis', () => {
    const out = sanitizeHtmlString(
      '<img src="/files/a.png"><img data-emoji="true" src="https://old.example/api/emojis/e1/stream">',
    );
    expect(out).toContain('src="/files/a.png"');
    expect(out).toContain('src="https://api.spaces.example/api/emojis/e1/stream"');
  });

  it('turns a remote image into a link', () => {
    expect(withoutRemoteLoads(`<img src="${remote}" alt="chart">`)).toBe(
      `<a href="${remote}" target="_blank" rel="noopener noreferrer nofollow">Image: chart (attacker.example)</a>`,
    );
    expect(withoutRemoteLoads(`<a href="/x"><img src="${remote}"></a>`)).toBe(
      '<a href="/x"><span>Image (attacker.example)</span></a>',
    );
  });

  it('removes every other automatic source', () => {
    const out = withoutRemoteLoads(
      `<style>p{background:url(${remote})}</style><picture><source srcset="${remote}"><img src="/a.png" srcset="${remote} 2x"></picture><video poster="${remote}" src="${remote}"></video><audio src="${remote}"></audio><input type="image" src="${remote}"><svg><image href="${remote}"/><use xlink:href="${remote}"/><rect fill="url(${remote})" mask="url(#m), url(${remote})"/></svg><embed src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><image href='${remote}'/></svg>"><table background="${remote}"></table><div style="background:url(${remote})"></div><template><img src="${remote}"></template><link rel="stylesheet" href="${remote}">`,
    );
    expect(out.replace(/<a [^>]*>[^<]*<\/a>/g, '')).not.toContain('attacker');
    expect(out).toContain('<img src="/a.png">');
  });

  it("are dropped from a flow card's style, which is otherwise the same object", () => {
    const plain = { color: 'red', padding: 4 };
    expect(withoutStyleLoads(plain)).toBe(plain);
    expect(
      withoutStyleLoads({ ...plain, backgroundImage: 'url(https://evil.test/p.png?budget=48250)' }),
    ).toEqual(plain);
  });
});

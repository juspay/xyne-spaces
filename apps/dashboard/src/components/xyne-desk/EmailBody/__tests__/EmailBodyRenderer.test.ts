// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { buildIframeSrcdoc } from '../EmailBodyRenderer';

vi.mock('../../../../machines/attachmentViewerMachine', () => ({ attachmentViewerActor: {} }));
vi.mock('../../../../config', () => ({ API_BASE_URL: '/api' }));
vi.mock('../../../../services/claw/clawRequest', () => ({ CLAW_API_BASE: '/claw' }));
vi.mock('../useCidImageResolver', () => ({ useCidImageResolver: vi.fn() }));

const build = (
  body: string,
  show = false,
): { page: Document; policy: string; blocked: boolean } => {
  const built = buildIframeSrcdoc(body, show, html => html.replace('cid:logo', 'blob:logo'));
  const page = new DOMParser().parseFromString(built.srcdoc, 'text/html');
  const policy = page.head.firstElementChild?.getAttribute('content') ?? '';
  return { page, policy, blocked: built.hasBlockedImages };
};

describe('received mail rendering', () => {
  it.each([
    '<img src="https://evil.test/p.png">',
    '<img src="//evil.test/p.png">',
    '<video poster="https://evil.test/p.png" src="https://evil.test/v.mp4"></video>',
    '<audio src="https://evil.test/a.mp3"></audio>',
    '<video><source src="https://evil.test/v.mp4"><track src="https://evil.test/t.vtt"></video>',
    '<picture><source srcset="https://evil.test/p.png"><img src="cid:logo"></picture>',
    '<table background="https://evil.test/p.png"><tr><td>x</td></tr></table>',
    '<div style="list-style-image: url(https://evil.test/p.png)">x</div>',
    '<div style="cursor: u\\72l(&quot;https://evil.test/p.png&quot;), auto">x</div>',
    '<div style="background-image: image-set(\'https://evil.test/p.png\' 1x)">x</div>',
    '<p>x</p><style>@import "https://evil.test/a.css";</style >',
    '<p>x</p><style>p { background: url(https://evil.test/p.png) }</style >',
    '<svg><image href="https://evil.test/p.png" /></svg>',
    '<img srcset="https://evil.test/p.png 1x"><input type="image" src="https://evil.test/p.png">',
  ])('keeps %s from loading', body => {
    const { srcdoc } = buildIframeSrcdoc(body, false, html => html);
    // Only the inert record of a blocked image's address may remain.
    expect(srcdoc.replace(/data-blocked-src="[^"]*"/g, '')).not.toContain('evil.test');
  });

  it('keeps embedded and own images and the rest of a blocked style', () => {
    const { page, blocked } = build(
      `<img src="cid:logo"><img src="data:image/png;base64,AA"><img src="${window.location.origin}/a.png">` +
        '<div style="background: url(data:image/png;base64,AA); color: red; border-image: url(https://evil.test/b)">x</div>',
    );
    expect([...page.images].map(img => img.getAttribute('src'))).toEqual([
      'blob:logo',
      'data:image/png;base64,AA',
      `${window.location.origin}/a.png`,
    ]);
    const style = page.querySelector('div[style]')?.getAttribute('style');
    expect(style).toContain('data:image/png;base64,AA');
    expect(style).toContain('color: red');
    expect(style).not.toContain('border-image');
    expect(blocked).toBe(true);
  });

  it('lets remote images through only once the reader asks', () => {
    const body = '<img src="https://cdn.test/p.png">';
    const before = build(body);
    const after = build(body, true);

    expect(before.blocked).toBe(true);
    expect(before.policy).toContain("default-src 'none'");
    expect(before.policy).not.toContain('https:');
    expect(after.page.images[0]?.getAttribute('src')).toBe('https://cdn.test/p.png');
    expect(after.policy).toMatch(/img-src [^;]* https: http:;/);
    expect(after.policy).toContain("default-src 'none'");
    expect(after.policy).not.toMatch(/script-src|frame-src|connect-src/);
  });
});

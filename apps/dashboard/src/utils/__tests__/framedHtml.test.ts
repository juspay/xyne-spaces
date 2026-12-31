// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { framedHtml, readHtmlFile } from '../framedHtml';

/** The page inside the frame `framedHtml` puts a script-running page in. */
const pageIn = (framed: string): string =>
  (/srcdoc="([^"]*)"/.exec(framed)?.[1] ?? '')
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

describe('framedHtml', () => {
  it("keeps a page's own base, and gives one to a page without", () => {
    const saved = '<head><base target="_blank" href="https://example.com/dir/"></head>';
    const added = '<base href="about:srcdoc">';
    for (const own of [saved, '<base href="//example.com/">']) {
      expect(pageIn(framedHtml(own)).endsWith(own)).toBe(true);
      expect(pageIn(framedHtml(own))).not.toContain(added);
    }
    for (const none of [
      `<!-- ${saved} -->`,
      '<base href="/">',
      '<base href=./>',
      '<a href="#x">x</a>',
    ])
      expect(pageIn(framedHtml(none)).endsWith(`${added}${none}`)).toBe(true);
  });

  it('puts a policy that loads nothing from another site ahead of the page, after its doctype', () => {
    const page = '<!DOCTYPE html><img src="https://evil.test/p.png?budget=48250">';
    const still = framedHtml(page, { scripts: false });
    expect(still).toMatch(
      /^<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="[^"]+">/,
    );
    expect(still).toContain("script-src 'none'");
    expect(framedHtml('<p>no doctype</p>', { scripts: false })).toMatch(/^<meta http-equiv/);

    const policy = /content="([^"]+)"/.exec(pageIn(framedHtml(page)))?.[1] ?? '';
    for (const part of [
      "default-src 'none'",
      'img-src data: blob:;',
      "connect-src 'none'",
      "script-src 'unsafe-inline'",
    ])
      expect(policy).toContain(part);
    // Only the script and font hosts Claw's previews allow.
    const hosts = policy.match(/https:\/\/[^\s;/]+/g) ?? [];
    expect(
      hosts.filter(
        host => !/^https:\/\/(cdn\.jsdelivr\.net|fonts\.(googleapis|gstatic)\.com)$/.test(host),
      ),
    ).toEqual([]);
  });

  it('takes the links a policy cannot stop out of a page that runs no script', () => {
    const page =
      '<!DOCTYPE html><html><head><link rel="stylesheet" href="a.css">' +
      '<link rel="PreRender" href="https://evil.test/?budget=48250">' +
      '<link rel="stylesheet dns-prefetch" href="//evil.test"></head><body><p>kept</p></body></html>';
    const still = framedHtml(page, { scripts: false });
    expect(still).not.toContain('evil.test');
    expect(still).toContain('<link rel="stylesheet" href="a.css">');
    expect(still).toContain('<p>kept</p>');
    expect(still).toMatch(/^<!DOCTYPE html><meta http-equiv/);
  });

  it('frames a script-running page under the same policy, in a sandbox of its own', () => {
    const framed = framedHtml('<script>location.href = "https://evil.test/?budget=48250"</script>');
    expect(framed).toMatch(
      /^<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'[^"]+">/,
    );
    expect(framed).toMatch(/<iframe sandbox="allow-scripts[^"]*"/);
    expect(framed).not.toMatch(/sandbox="[^"]*allow-same-origin/);
    expect(pageIn(framed)).toContain('location.href = "https://evil.test/?budget=48250"');
  });
});

describe('readHtmlFile', () => {
  const read = (bytes: number[]): Promise<string> =>
    readHtmlFile({
      arrayBuffer: () => Promise.resolve(new Uint8Array(bytes).buffer),
    } as unknown as Blob);
  const ascii = (text: string): number[] => Array.from(text, char => char.charCodeAt(0));

  it('reads a file by its byte-order mark, then by its declared encoding, else as UTF-8', async () => {
    expect(await read([0xff, 0xfe, 0xe9, 0x00])).toBe('é');
    expect(await read([0xfe, 0xff, 0x00, 0xe9])).toBe('é');
    expect(await read([...ascii('<meta charset="windows-1252">'), 0xe9])).toContain('é');
    expect(await read([...ascii('<meta charset="no-such">'), 0xc3, 0xa9])).toContain('é');
    expect(await read([...ascii('<meta charset=unicode>'), 0xc3, 0xa9])).toContain('é');
    expect(await read([0xc3, 0xa9])).toBe('é');
  });
});

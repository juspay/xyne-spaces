import { describe, expect, it } from 'vitest';
import { framedHtml, readHtmlFile } from '../framedHtml';

describe('framedHtml', () => {
  it("keeps a page's own base, and gives one to a page without", () => {
    const saved = '<head><base target="_blank" href="https://example.com/dir/"></head>';
    expect(framedHtml(saved)).toBe(saved);
    expect(framedHtml('<base href="//example.com/">')).toBe('<base href="//example.com/">');
    for (const none of [`<!-- ${saved} -->`, '<base href="/">', '<base href=./>'])
      expect(framedHtml(none)).toBe(`<base href="about:srcdoc">${none}`);
    expect(framedHtml('<a href="#x">x</a>')).toBe('<base href="about:srcdoc"><a href="#x">x</a>');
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

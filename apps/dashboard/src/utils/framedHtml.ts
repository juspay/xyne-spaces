/** `html` for an iframe's srcdoc. A page without a base of its own gets one that keeps its #links inside it. */
export const framedHtml = (html: string): string =>
  /<base\s[^>]*href/i.test(html) ? html : `<base href="about:srcdoc">${html}`;

/** An HTML file's text: in the encoding its first bytes mark, else the one it declares, else UTF-8. */
export async function readHtmlFile(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  const marked = /^(?:(\xff\xfe)|(\xfe\xff)|\xef\xbb\xbf)/.exec(head);
  const declared = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1];
  const encoding = marked ? (marked[1] ? 'utf-16le' : marked[2] ? 'utf-16be' : 'utf-8') : declared;
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

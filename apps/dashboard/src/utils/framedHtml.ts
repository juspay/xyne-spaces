/** `html` for an iframe's srcdoc. A page without an absolute base of its own gets one that keeps its #links inside it. */
export const framedHtml = (html: string): string =>
  /<base\s[^>]*href\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html.replace(/<!--[\s\S]*?-->/g, ''))
    ? html
    : `<base href="about:srcdoc">${html}`;

/** An HTML file's text: in the encoding its first bytes mark, else the one it declares, else UTF-8. */
export async function readHtmlFile(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  const marked = /^(?:(\xff\xfe)|(\xfe\xff)|\xef\xbb\xbf)/.exec(head);
  const declared = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1];
  const encoding = marked ? (marked[1] ? 'utf-16le' : marked[2] ? 'utf-16be' : 'utf-8') : declared;
  try {
    const decoder = new TextDecoder(encoding);
    // Its declaration was readable as it is, so an unmarked file isn't UTF-16.
    if (marked || !decoder.encoding.startsWith('utf-16')) return decoder.decode(bytes);
  } catch {
    // An encoding this browser doesn't know.
  }
  return new TextDecoder().decode(bytes);
}

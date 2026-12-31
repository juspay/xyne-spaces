/**
 * What a framed file may load: its own inline code and embedded images, Google's fonts and mermaid,
 * as Claw's previews allow (xyne-claw-auth frontend lib/previewHtml.ts). Nothing else: a file can
 * carry text an agent copied from mail or the web, and a remote image, stylesheet or request would
 * send whatever its address encodes to that host as soon as the file is shown.
 */
const framedPolicy = (scripts: boolean): string =>
  [
    "default-src 'none'",
    scripts
      ? "script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net/npm/mermaid@11/ https://cdn.jsdelivr.net/npm/mermaid@10/ https://cdn.jsdelivr.net/npm/mermaid/"
      : "script-src 'none'",
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    'font-src data: https://fonts.gstatic.com',
    'img-src data: blob:',
    'media-src data: blob:',
    "connect-src 'none'",
    "form-action 'none'",
  ].join('; ');

/**
 * A script-running page's frame. The policy can't stop a page sending itself to another address
 * (a script, a `<meta>` refresh); only the page that frames it can, so it goes in a frame of its
 * own inside this one, which allows no address and passes messages both ways. The inner sandbox
 * gives it an origin apart from this page's: never drop it.
 */
const withinFrame = (page: string, meta: string): string =>
  `<!doctype html>${meta}<style>html,body,iframe{display:block;width:100%;height:100%;margin:0;border:0}body{overflow:hidden}</style>` +
  `<iframe sandbox="allow-scripts allow-popups allow-forms allow-modals" referrerpolicy="no-referrer" srcdoc="${page
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')}"></iframe>` +
  `<script>(function(){var inner=document.querySelector('iframe').contentWindow;addEventListener('message',function(e){` +
  `if(e.source===parent)inner.postMessage(e.data,'*');else if(e.source===inner)parent.postMessage(e.data,'*');});})();</script>`;

/**
 * A page without the links Chrome follows whatever the policy and the sandbox say (`prerender`
 * makes a request with no click): only a plain stylesheet link stays. For a page that runs no
 * script, which could put one back. Read as the frame will read it, and again until none is left,
 * since writing a page out can bring one into being.
 */
function withoutLinkLoads(html: string): string {
  let page = html;
  for (let pass = 0; pass < 5; pass++) {
    const doc = new DOMParser().parseFromString(page, 'text/html');
    const links = [...doc.querySelectorAll('link')].filter(
      link => link.getAttribute('rel')?.trim().toLowerCase() !== 'stylesheet',
    );
    if (links.length === 0) return page;
    for (const link of links) link.remove();
    page = `${doc.doctype ? '<!DOCTYPE html>' : ''}${doc.documentElement.outerHTML}`;
  }
  return '';
}

/**
 * `html` for an iframe's srcdoc, under the policy above (`scripts: false` for a frame whose
 * sandbox runs none). A page without an absolute base of its own gets one that keeps its #links
 * inside it.
 */
export function framedHtml(raw: string, { scripts = true }: { scripts?: boolean } = {}): string {
  const html = scripts ? raw : withoutLinkLoads(raw);
  // Comments out first, until none is left: removing one can join the halves of another.
  let bare = html;
  for (let before = ''; before !== bare; ) {
    before = bare;
    bare = bare.replace(/<!--[\s\S]*?-->/g, '');
  }
  const ownBase = /<base\s[^>]*href\s*=\s*["']?\s*(?:https?:)?\/\//i.test(bare);
  // Ahead of everything in the page but its doctype, which must stay first to count.
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? '';
  const meta = `<meta http-equiv="Content-Security-Policy" content="${framedPolicy(scripts)}"><meta name="referrer" content="no-referrer">`;
  const page = `${doctype}${meta}${ownBase ? '' : '<base href="about:srcdoc">'}${html.slice(doctype.length)}`;
  return scripts ? withinFrame(page, meta) : page;
}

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

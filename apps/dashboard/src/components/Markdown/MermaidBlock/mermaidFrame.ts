import type { Mermaid } from 'mermaid';
import mermaidUrl from 'mermaid/dist/mermaid.min.js?url';

const FONT_WAIT_MS = 3_000;

interface MermaidFrame {
  mermaid: Mermaid;
  /** Settles once the font has `text`'s characters, or after a short wait: labels are measured with it. */
  fontFor: (text: string) => Promise<unknown>;
}

let frame: Promise<MermaidFrame> | undefined;

/**
 * Mermaid in a hidden page of its own. It draws a diagram into the page it runs in, so that page
 * may load only Mermaid itself, the app's styles and fonts, and embedded images.
 */
export function mermaidFrame(): Promise<MermaidFrame> {
  frame ??= openFrame().catch((err: unknown) => {
    frame = undefined;
    throw err;
  });
  return frame;
}

async function openFrame(): Promise<MermaidFrame> {
  const script = new URL(mermaidUrl, window.location.href);
  const policy = [
    "default-src 'none'",
    `script-src 'self' ${script.origin}`,
    `style-src 'self' 'unsafe-inline' ${script.origin} https://fonts.googleapis.com`,
    `font-src 'self' ${script.origin} https://fonts.gstatic.com data:`,
    'img-src data:',
  ].join('; ');
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.tabIndex = -1;
  // Laid out at the window's size, which some diagrams are drawn to, but not seen.
  iframe.style.cssText =
    'position:fixed;left:-10000px;top:0;width:100vw;height:100vh;border:0;visibility:hidden';
  iframe.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><body></body>`;
  try {
    await settled(iframe, () => document.body.append(iframe));
    const page = iframe.contentDocument;
    if (!page) throw new Error('The diagram page did not open');
    // The app's own styles: labels are measured as they are shown.
    const stylesReady = Promise.allSettled(
      [...document.head.querySelectorAll<HTMLElement>('link[rel="stylesheet"], style')].map(
        async style => {
          const copy = page.importNode(style, true);
          const add = (): void => page.head.append(copy);
          if (style instanceof HTMLLinkElement) await settled(copy, add);
          else add();
        },
      ),
    );
    const loader = page.createElement('script');
    loader.src = script.href;
    await settled(loader, () => page.head.append(loader));
    const { mermaid } = iframe.contentWindow as unknown as { mermaid?: Mermaid };
    if (!mermaid) throw new Error('Mermaid did not load');
    return {
      mermaid,
      fontFor: text =>
        Promise.race([
          stylesReady.then(() =>
            Promise.allSettled(['400', '700'].map(w => page.fonts.load(`${w} 16px Inter`, text))),
          ),
          new Promise(resolve => setTimeout(resolve, FONT_WAIT_MS)),
        ]),
    };
  } catch (err) {
    iframe.remove();
    throw err;
  }
}

const settled = (element: HTMLElement, start: () => void): Promise<void> =>
  new Promise((resolve, reject) => {
    element.addEventListener('load', () => resolve(), { once: true });
    element.addEventListener('error', () => reject(new Error('Mermaid did not load')), {
      once: true,
    });
    start();
  });

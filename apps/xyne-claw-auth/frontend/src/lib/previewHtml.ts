/**
 * What a previewed HTML file may load. Designs and reports are written as one self-contained file,
 * so a preview gets its own inline code, embedded images, Google's fonts and mermaid (for its
 * diagrams), and nothing else. The shared page has the same policy (backend routes/design-shares.ts).
 */
const PREVIEW_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net/npm/mermaid@11/ https://cdn.jsdelivr.net/npm/mermaid@10/ https://cdn.jsdelivr.net/npm/mermaid/",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src data: https://fonts.gstatic.com",
  "img-src data: blob:",
  "media-src data: blob:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** `html` with PREVIEW_POLICY ahead of everything in it. The empty icon keeps a tab from asking for /favicon.ico, which the policy refuses. */
const withPolicy = (html: string): string =>
  `<!doctype html><meta http-equiv="Content-Security-Policy" content="${PREVIEW_POLICY}"><link rel="icon" href="data:,">${html}`;

/**
 * The page that shows a previewed file (public/preview.html). It is served sandboxed and without a
 * script policy, so every other Claw page can keep a strict one.
 */
export const PREVIEW_PAGE = `${import.meta.env.BASE_URL}preview.html`;

/** Sends `html` to the preview page in `target()` once that page asks for it. Returns a function that stops waiting. */
export function sendToPreview(target: () => Window | null | undefined, html: string, title?: string): () => void {
  const onMessage = (event: MessageEvent): void => {
    if (!event.source || event.source !== target() || event.data?.type !== "xyne-preview-ready") return;
    stop();
    // The page has no origin to name here. It is the window we opened, and the file is all it gets.
    (event.source as Window).postMessage({ type: "xyne-preview-file", html: withPolicy(html), title }, "*");
  };
  const stop = (): void => window.removeEventListener("message", onMessage);
  window.addEventListener("message", onMessage);
  return stop;
}

/** How long a new tab has to load what it shows. */
const TAB_LOAD_MS = 60_000;

function openBlob(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(url), TAB_LOAD_MS);
}

/** Opens an HTML file in a new tab, on the preview page. That page lets go of this one when it has the file. */
export function openHtmlInNewTab(html: string, title: string): void {
  const tab = window.open(PREVIEW_PAGE, "_blank");
  if (!tab) return;
  window.setTimeout(sendToPreview(() => tab, html, title), TAB_LOAD_MS);
}

/** Types a browser shows without running anything in them. */
const SHOWN_AS_IS = /^(?:image\/(?:png|jpe?g|gif|webp|avif|bmp)|application\/pdf|audio\/[\w.+-]+|video\/[\w.+-]+)$/;
const SHOWN_AS_TEXT = /^(?:text\/|application\/(?:json|javascript|xml)$|.*\+(?:xml|json)$)/;

/** Opens a file in a new tab: HTML and SVG on the preview page, other markup and code as plain text. Anything unknown is downloaded. */
export async function openFileInNewTab(file: Blob, name: string): Promise<void> {
  const type = file.type.split(";")[0]!.trim().toLowerCase();
  if (type === "text/html") return openHtmlInNewTab(await file.text(), name);
  if (type === "image/svg+xml") {
    return openHtmlInNewTab(`<img alt="" style="max-width:100%" src="data:image/svg+xml,${encodeURIComponent(await file.text())}">`, name);
  }
  if (SHOWN_AS_IS.test(type)) return openBlob(new Blob([file], { type }));
  if (SHOWN_AS_TEXT.test(type)) return openBlob(new Blob([file], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([file], { type: "application/octet-stream" }));
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), TAB_LOAD_MS);
}

import d2Url from '@terrastruct/d2?url';
import axios from 'axios';

export interface D2Drawing {
  source: string;
  themeID: number;
  /** How long each board of a chart with several is shown. */
  animateInterval: number;
}

interface D2Answer {
  started?: boolean;
  svg?: unknown;
  error?: string;
}

const DRAW_TIMEOUT_MS = 30_000;
/** The desktop app's page policy stops the frame's script, so it never answers there. */
const START_TIMEOUT_MS = 5_000;

/** In characters. A larger drawing would hold up the page that shows it. */
const MAX_SVG = 5_000_000;

const POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob:",
  'worker-src blob:',
].join('; ');

let d2Code: Promise<Blob> | undefined;

function loadD2(): Promise<Blob> {
  d2Code ??= axios
    .get<Blob>(d2Url, { responseType: 'blob' })
    .then(({ data }) => new Blob([data], { type: 'text/javascript' }))
    .catch((err: unknown) => {
      d2Code = undefined;
      throw err;
    });
  return d2Code;
}

const PAGE = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><script>
// D2 starts a module worker from a blob, which a page with no origin can't: a plain one loads it.
const PlainWorker = Worker;
Worker = function (url) {
  const start = \`const early = [];
    onmessage = event => early.push(event);
    import(\${JSON.stringify(url)}).then(() => early.forEach(event => onmessage(event)));\`;
  return new PlainWorker(URL.createObjectURL(new Blob([start], { type: 'text/javascript' })));
};
async function draw(code, { source, themeID, animateInterval }) {
  const { D2 } = await import(URL.createObjectURL(code));
  const d2 = new D2();
  const { diagram, renderOptions } = await d2.compile({
    fs: { index: source },
    options: { layout: 'dagre', pad: 20 },
  });
  const boards = (diagram.steps?.length ?? 0) + (diagram.scenarios?.length ?? 0);
  return d2.render(diagram, {
    ...renderOptions,
    themeID,
    noXMLTag: true,
    ...(boards > 0 ? { target: '*', animateInterval } : {}),
  });
}
addEventListener('message', ({ data, ports: [port] }) => {
  port.postMessage({ started: true });
  draw(data.code, data.drawing).then(
    svg => port.postMessage({ svg }),
    err => port.postMessage({ error: String(err?.message ?? err) }),
  );
}, { once: true });
</script>`;

/**
 * D2's SVG for a chart. Each chart is drawn in a hidden page of its own, with no origin and no
 * network, that is removed once it is drawn.
 */
export async function drawD2(drawing: D2Drawing): Promise<string> {
  const code = await loadD2();
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.style.display = 'none';
  iframe.srcdoc = PAGE;
  const { port1, port2 } = new MessageChannel();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const failAfter = (ms: number): void => {
        clearTimeout(timer);
        timer = setTimeout(() => reject(new Error('D2 did not draw the chart in time')), ms);
      };
      failAfter(DRAW_TIMEOUT_MS);
      port1.onmessage = ({ data }: MessageEvent<D2Answer>): void => {
        if (data.started) failAfter(DRAW_TIMEOUT_MS);
        else if (typeof data.svg === 'string' && data.svg.length <= MAX_SVG) resolve(data.svg);
        else reject(new Error(data.error ?? 'D2 did not draw the chart'));
      };
      iframe.onload = (): void => {
        failAfter(START_TIMEOUT_MS);
        iframe.contentWindow?.postMessage({ code, drawing }, '*', [port2]);
      };
      document.body.append(iframe);
    });
  } finally {
    clearTimeout(timer);
    port1.close();
    iframe.remove();
  }
}

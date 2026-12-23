import { domToPng } from 'modern-screenshot';

const PROTOCOL_VERSION = 1;
const TRANSPARENT = 'rgba(0, 0, 0, 0)';
const CAPTURE_TIMEOUT_MS = 10_000;
const PAINT_TIMEOUT_MS = 15_000;
const QUIET_MS = 600;
const CAPTURE_MARK = 'data-xyne-capture';
const NOWRAP_TOKEN = 'nowrap';
const PLACEHOLDER_TOKEN = 'placeholder-';
const OPTICAL_SIZE_TOKEN = 'opsz-';
const CAPTURE_SCALE = 2;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const FREEZE_MOTION_CSS =
  '*,*::before,*::after{transition:none!important;animation:none!important}';

interface CaptureRequest {
  source: 'xyne-artifact-host';
  type: 'capture';
  requestId: string;
  width: number;
  height: number;
}

function isCaptureRequest(value: unknown): value is CaptureRequest {
  if (!value || typeof value !== 'object') return false;
  const message = value as Partial<CaptureRequest>;
  return (
    message.source === 'xyne-artifact-host' &&
    message.type === 'capture' &&
    typeof message.requestId === 'string' &&
    Number.isFinite(message.width) &&
    Number.isFinite(message.height)
  );
}

function reply(message: Record<string, unknown>): void {
  window.parent.postMessage({ source: 'xyne-artifact', v: PROTOCOL_VERSION, ...message }, '*');
}

function backgroundOf(element: Element): string {
  const color = window.getComputedStyle(element).backgroundColor;
  return color && color !== TRANSPARENT ? color : '';
}

function waitForPaint(): Promise<void> {
  return new Promise(resolve => {
    let quietTimer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => arm());
    const finish = (): void => {
      clearTimeout(deadline);
      clearTimeout(quietTimer);
      observer.disconnect();
      resolve();
    };
    const deadline = setTimeout(finish, PAINT_TIMEOUT_MS);
    function arm(): void {
      clearTimeout(quietTimer);
      const root = document.getElementById('root');
      if (root && root.childNodes.length > 0) quietTimer = setTimeout(finish, QUIET_MS);
    }
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    arm();
  });
}

function lineCount(element: Element): number {
  const range = document.createRange();
  range.selectNodeContents(element);
  const tops = new Set<number>();
  for (const rect of range.getClientRects()) {
    if (rect.width > 0) tops.add(Math.round(rect.top));
  }
  return tops.size;
}

function hasOwnText(element: Element): boolean {
  return [...element.childNodes].some(
    node => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim()),
  );
}

interface CaptureStage {
  rules: string[];
  release: () => void;
}

function stageForCapture(): CaptureStage {
  const freeze = document.createElement('style');
  freeze.textContent = FREEZE_MOTION_CSS;
  document.head.appendChild(freeze);
  void window.getComputedStyle(document.body).color;

  const rules = [`[${CAPTURE_MARK}~="${NOWRAP_TOKEN}"]{white-space:nowrap!important}`];
  const marked: Element[] = [];
  const mark = (element: Element, token: string): void => {
    const existing = element.getAttribute(CAPTURE_MARK);
    element.setAttribute(CAPTURE_MARK, existing ? `${existing} ${token}` : token);
    if (!existing) marked.push(element);
  };

  const opticalSizes = new Set<string>();
  let fields = 0;
  for (const element of document.body.querySelectorAll('*')) {
    if (hasOwnText(element)) {
      if (lineCount(element) === 1) mark(element, NOWRAP_TOKEN);
      const style = window.getComputedStyle(element);
      if (style.fontVariationSettings === 'normal' && style.fontOpticalSizing !== 'none') {
        const size = String(Math.round(parseFloat(style.fontSize) * 100) / 100);
        const token = `${OPTICAL_SIZE_TOKEN}${size}`;
        mark(element, token);
        if (!opticalSizes.has(size)) {
          opticalSizes.add(size);
          rules.push(
            `[${CAPTURE_MARK}~="${token}"]{font-variation-settings:'opsz' ${size}!important}`,
          );
        }
      }
    }
    if (
      (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
      element.placeholder
    ) {
      const placeholder = window.getComputedStyle(element, '::placeholder');
      const token = `${PLACEHOLDER_TOKEN}${fields}`;
      fields += 1;
      mark(element, token);
      rules.push(
        `[${CAPTURE_MARK}~="${token}"]::placeholder{color:${placeholder.color}!important;-webkit-text-fill-color:${placeholder.color}!important;opacity:${placeholder.opacity}!important}`,
      );
    }
  }

  return {
    rules,
    release: (): void => {
      freeze.remove();
      for (const element of marked) element.removeAttribute(CAPTURE_MARK);
    },
  };
}

async function capture({ requestId, width, height }: CaptureRequest): Promise<void> {
  try {
    await waitForPaint();
    await document.fonts.ready;
    const stage = stageForCapture();
    let dataUrl: string;
    try {
      dataUrl = await domToPng(document.documentElement, {
        width,
        height,
        scale: CAPTURE_SCALE,
        timeout: CAPTURE_TIMEOUT_MS,
        backgroundColor:
          backgroundOf(document.body) || backgroundOf(document.documentElement) || '#ffffff',
        onCreateForeignObjectSvg: svg => {
          const style = document.createElementNS(SVG_NAMESPACE, 'style');
          style.textContent = stage.rules.join('\n');
          svg.appendChild(style);
        },
      });
    } finally {
      stage.release();
    }
    reply({ type: 'capture-result', requestId, dataUrl });
  } catch (error) {
    reply({
      type: 'capture-result',
      requestId,
      error: error instanceof Error ? error.message : 'The picture could not be taken.',
    });
  }
}

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window.parent || !isCaptureRequest(event.data)) return;
  void capture(event.data);
});

import { logger, Event as LogEvent } from '../../../utils/logger';
import { sanitizeD2Svg } from './D2Block.sanitize';
import { drawD2 } from './d2Frame';

let d2Queue: Promise<unknown> = Promise.resolve();

function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const result = d2Queue.then(fn, fn);
  d2Queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

const SVG_CACHE_VERSION = 'v6-animated';
const svgCache = new Map<string, string>();
const cacheKey = (source: string, isDark: boolean): string =>
  `${SVG_CACHE_VERSION}:${isDark ? 'd' : 'l'}:${source}`;

const D2_THEME_LIGHT = 0;
const D2_THEME_DARK = 201;

const D2_ANIMATE_INTERVAL_MS = 1400;

export function isLikelyCompleteD2(source: string): boolean {
  const trimmed = source.trim();
  if (!trimmed) return false;
  let balance = 0;
  for (const ch of trimmed) {
    if (ch === '{') balance++;
    else if (ch === '}') balance--;
    if (balance < 0) return false;
  }
  return balance === 0;
}

export function makeSvgResponsive(svg: string): string {
  // The background: a tag is matched whole and then looked into, so a long one stays quick.
  let out = svg.replace(/<rect\b[^<>]*>(?:<\/rect>)?/g, tag => {
    const at = tag.search(/\bfill-N7\b/);
    return at >= 0 && /\sstroke-width="0"/.test(tag.slice(at)) ? '' : tag;
  });
  out = out.replace(/<svg\b([^<>]*)>/, (_full, attrs: string) => {
    const cleaned = attrs
      .replace(/\s(width|height)="[^"]*"/g, '')
      .replace(/\sstyle="[^"]*"/g, '')
      .replace(/\spreserveAspectRatio="[^"]*"/g, '');
    const style =
      'width:100%;max-width:var(--d2-max-w,560px);height:auto;' +
      'max-height:var(--d2-max-h,400px);display:block;margin:0 auto;';
    return `<svg${cleaned} preserveAspectRatio="xMidYMid meet" style="${style}">`;
  });
  return out;
}

interface RenderD2Params {
  source: string;
  isDark: boolean;
  onSuccess: (svg: string) => void;
  onError: (error: string) => void;
  onLoading: (isLoading: boolean) => void;
}

export async function renderD2Diagram({
  source,
  isDark,
  onSuccess,
  onError,
  onLoading,
}: RenderD2Params): Promise<void> {
  if (!source.trim()) return;

  const cached = svgCache.get(cacheKey(source, isDark));
  if (cached) {
    onSuccess(cached);
    onError('');
    onLoading(false);
    return;
  }

  onLoading(true);
  try {
    const svg = await runExclusive(async () => {
      const rendered = await drawD2({
        source,
        themeID: isDark ? D2_THEME_DARK : D2_THEME_LIGHT,
        animateInterval: D2_ANIMATE_INTERVAL_MS,
      });
      // Sanitize before the SVG is cached or reaches dangerouslySetInnerHTML.
      return sanitizeD2Svg(makeSvgResponsive(rendered));
    });
    svgCache.set(cacheKey(source, isDark), svg);
    onSuccess(svg);
    onError('');
  } catch (err) {
    logger.error(LogEvent.FRONTEND_ERROR, {
      message: 'D2 rendering error',
      error: err,
    });
    onError(err instanceof Error ? err.message : 'Failed to render D2 diagram');
  } finally {
    onLoading(false);
  }
}

export { copyToClipboard, downloadDiagramAsPng } from '../MermaidBlock/MermaidBlock.utils';

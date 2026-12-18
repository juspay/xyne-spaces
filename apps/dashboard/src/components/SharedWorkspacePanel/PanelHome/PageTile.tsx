import {
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import useMeasure from '../../../hooks/useMeasure';
import { UnmountWhenCovered } from '../../../hooks/usePageCoverage';
import { cn } from '../../../utils/classNames';
import { usePageHtml } from './useThumbnailData';

const PAGE_WIDTH = 1024;
const PAGE_HEIGHT = 640;
const SHOW_ANYWAY_MS = 10_000;
const NEAR_VIEW_MARGIN = '200px';

function useNearView(ref: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      entries => setNear(entries.some(entry => entry.isIntersecting)),
      { rootMargin: NEAR_VIEW_MARGIN },
    );
    observer.observe(element);
    return (): void => observer.disconnect();
  }, [ref]);
  return near;
}

export function PageTile({
  source,
  title,
  enabled,
  loading,
  fallback,
}: {
  source: string;
  title: string;
  enabled: boolean;
  loading: ReactNode;
  fallback: ReactNode;
}): ReactElement {
  const { status, html } = usePageHtml(source, enabled);
  const boxRef = useRef<HTMLSpanElement>(null);
  const { width } = useMeasure({ ref: boxRef, observeResize: true });
  const near = useNearView(boxRef);
  const [painted, setPainted] = useState(false);

  useEffect(() => {
    if (!html) return;
    const timer = window.setTimeout(() => setPainted(true), SHOW_ANYWAY_MS);
    return (): void => window.clearTimeout(timer);
  }, [html]);

  if (status === 'failed') return <>{fallback}</>;

  const scale = width / PAGE_WIDTH;
  return (
    <span ref={boxRef} inert className='absolute inset-0 overflow-hidden'>
      {painted ? null : (
        <span className='absolute inset-0 flex items-center justify-center'>{loading}</span>
      )}
      {html && near && scale > 0 ? (
        <UnmountWhenCovered>
          <iframe
            title={title}
            srcDoc={html}
            sandbox='allow-scripts'
            referrerPolicy='no-referrer'
            onLoad={() => setPainted(true)}
            style={{ width: PAGE_WIDTH, height: PAGE_HEIGHT, transform: `scale(${scale})` }}
            className={cn(
              'pointer-events-none absolute top-0 left-0 origin-top-left border-0 bg-white',
              painted ? 'animate-fade-in motion-reduce:animate-none' : 'opacity-0',
            )}
          />
        </UnmountWhenCovered>
      ) : null}
    </span>
  );
}

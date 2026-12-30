import { useEffect, useRef, useState, type ReactElement } from 'react';
import { inlineAuthenticatedImages } from '../../../utils/inlineAuthenticatedImages';
import { lockedPageHtml } from '../../SharedWorkspacePanel/PanelHome/pageTileHtml';
import {
  PreviewControls,
  PreviewSegmented,
  PreviewSkeletonView,
  usePreviewFind,
  usePreviewOpenFind,
} from '../chrome';
import { useFileText } from '../content';
import type { FindProvider } from '../find';
import type { PreviewerProps } from '../types';
import { CodeLines } from './code/CodeLines';
import { CodeFontSizeControls } from './code/codeFontSize';
import { createPageFinder, withPageFind } from './html/pageFind';

type View = 'rendered' | 'source';
const VIEWS = [
  { value: 'rendered', label: 'Preview' },
  { value: 'source', label: 'Source' },
] as const;

const LOCKED_SANDBOX = '';
const LOADED_SANDBOX = 'allow-scripts allow-popups';

const loadedVersions = new Set<string>();

async function versionKey(fileId: string, html: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html));
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0'));
  return `${fileId}:${hex.join('')}`;
}

function useLoadedVersion(
  fileId: string,
  html: string | null,
): {
  loaded: boolean;
  load: () => void;
} {
  const [version, setVersion] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setVersion(null);
    setLoaded(false);
    if (html === null) return undefined;
    let cancelled = false;
    void versionKey(fileId, html).then(
      key => {
        if (cancelled) return;
        setVersion(key);
        setLoaded(loadedVersions.has(key));
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [fileId, html]);
  const load = (): void => {
    if (version === null) return;
    loadedVersions.add(version);
    setLoaded(true);
  };
  return { loaded, load };
}

/**
 * The page the file is, drawn in a sandboxed frame — on white, as pages are written
 * to be — or its source, coloured. Both are searchable from the frame's find.
 */
export default function HtmlPreview(props: PreviewerProps): ReactElement {
  const text = useFileText(props.content);
  const [view, setView] = useState<View>('rendered');
  const { loaded, load } = useLoadedVersion(props.file.id, text);
  if (text === null) return <PreviewSkeletonView shape='document' />;

  return (
    <>
      <PreviewControls>
        {view === 'source' && <CodeFontSizeControls />}
        {view === 'rendered' && !loaded && (
          <button
            type='button'
            onClick={load}
            className='outline-hidden flex h-7 shrink-0 items-center rounded-md px-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:bg-foreground/8 focus-visible:text-foreground'
            data-track-category='FilePreview'
            data-track-name='HtmlLoadOutsideContent'
          >
            Load outside content
          </button>
        )}
        <PreviewSegmented label='View' value={view} options={VIEWS} onChange={setView} />
      </PreviewControls>
      {view === 'source' ? (
        <CodeLines text={text} language='xml' wrap />
      ) : loaded ? (
        <RenderedPage key='loaded' html={text} title={props.file.name} />
      ) : (
        <LockedPage html={text} title={props.file.name} />
      )}
    </>
  );
}

function LockedPage(props: { html: string; title: string }): ReactElement {
  const [page, setPage] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let html = props.html;
      try {
        html = (await inlineAuthenticatedImages(props.html)).html;
      } catch {
        html = props.html;
      }
      if (!cancelled) setPage(lockedPageHtml(html));
    })();
    return () => {
      cancelled = true;
    };
  }, [props.html]);
  return page !== null ? (
    <iframe
      srcDoc={page}
      title={props.title}
      sandbox={LOCKED_SANDBOX}
      referrerPolicy='no-referrer'
      className='h-full w-full border-0 bg-white'
    />
  ) : (
    <PreviewSkeletonView shape='document' />
  );
}

function RenderedPage(props: { html: string; title: string }): ReactElement {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  // The page as the frame is given it: its images inline, and the find script in it.
  const [page, setPage] = useState<string | null>(null);
  const openFind = usePreviewOpenFind();
  const [finder, setFinder] = useState<FindProvider | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // A sandboxed page sends no cookies, so images on the app's own, signed-in
      // addresses would fail: they are brought inline first.
      let html = props.html;
      try {
        html = (await inlineAuthenticatedImages(props.html)).html;
      } catch {
        // The page as it is, then.
      }
      if (!cancelled) setPage(withPageFind(html));
    })();
    return () => {
      cancelled = true;
    };
  }, [props.html]);

  // The page answers find from inside its own frame.
  useEffect(() => {
    if (page === null) return;
    const { finder: pageFinder, dispose } = createPageFinder(
      () => frameRef.current?.contentWindow ?? null,
      openFind,
    );
    setFinder(pageFinder);
    return () => {
      dispose();
      setFinder(null);
    };
  }, [page, openFind]);
  usePreviewFind(finder);

  return page !== null ? (
    <iframe
      ref={frameRef}
      srcDoc={page}
      title={props.title}
      sandbox={LOADED_SANDBOX}
      referrerPolicy='no-referrer'
      className='h-full w-full border-0 bg-white'
    />
  ) : (
    <PreviewSkeletonView shape='document' />
  );
}

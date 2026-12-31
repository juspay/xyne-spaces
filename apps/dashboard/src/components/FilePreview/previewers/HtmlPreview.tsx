import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { HtmlFrame } from '../../HtmlFrame/HtmlFrame';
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

/**
 * The page the file is, drawn in a sandboxed frame — on white, as pages are written
 * to be — or its source, coloured. Both are searchable from the frame's find.
 */
export default function HtmlPreview(props: PreviewerProps): ReactElement {
  const text = useFileText(props.content);
  const [view, setView] = useState<View>('rendered');
  if (text === null) return <PreviewSkeletonView shape='document' />;

  return (
    <>
      <PreviewControls>
        {view === 'source' && <CodeFontSizeControls />}
        <PreviewSegmented label='View' value={view} options={VIEWS} onChange={setView} />
      </PreviewControls>
      {view === 'source' ? (
        <CodeLines text={text} language='xml' wrap />
      ) : (
        <RenderedPage html={text} title={props.file.name} />
      )}
    </>
  );
}

function RenderedPage(props: { html: string; title: string }): ReactElement {
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  const page = useMemo(() => withPageFind(props.html), [props.html]);
  const openFind = usePreviewOpenFind();
  const [finder, setFinder] = useState<FindProvider | null>(null);

  // The page answers find from inside its own frame.
  useEffect(() => {
    if (!frame) return;
    const { finder: pageFinder, dispose } = createPageFinder(() => frame.contentWindow, openFind);
    setFinder(pageFinder);
    return () => {
      dispose();
      setFinder(null);
    };
  }, [frame, openFind]);
  usePreviewFind(finder);

  return (
    <HtmlFrame
      ref={setFrame}
      html={page}
      title={props.title}
      popups
      inlineImages
      className='h-full w-full border-0 bg-white'
      fallback={<PreviewSkeletonView shape='document' />}
    />
  );
}

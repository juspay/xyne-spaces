import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { API_BASE_URL } from '../../config';
import { fetchFile } from '../../services/clients/fileFetchService';
import { FilePreview } from '../FilePreview';
import ReadmeViewer from '../FileViewer/ReadmeViewer';
import { previewFileFor } from './itemDescriptor';
import { IFRAME_SANDBOX } from './iframeSandbox';
import { UnmountWhenCovered } from '../../hooks/usePageCoverage';
import { framedHtml } from '../../utils/framedHtml';

export { IFRAME_SANDBOX } from './iframeSandbox';

export function Centered({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className='flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground'>
      {children}
    </div>
  );
}

export function Spinner(): ReactElement {
  return (
    <div className='flex h-full items-center justify-center'>
      <div className='h-6 w-6 animate-spin rounded-full border-b-2 border-ring' />
    </div>
  );
}

export function useRemoteFile(
  url: string,
  fileName: string,
  mimeType: string,
): { file: File | null; loading: boolean; error: boolean } {
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);
    setFile(null);
    void fetchFile(url, fileName, mimeType)
      .then(loaded => {
        if (!cancelled) setFile(loaded);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [url, fileName, mimeType]);

  return { file, loading, error };
}

export function SandboxedFrame({ url, title }: { url: string; title: string }): ReactElement {
  // Not under full-page search: the page in it runs on there, out of reach, so it goes, as leaving
  // the page took it, and loads again on return.
  return (
    <UnmountWhenCovered fallback={<div className='h-full w-full bg-background' />}>
      <iframe
        src={url}
        title={title}
        sandbox={IFRAME_SANDBOX}
        className='h-full w-full border-0 bg-background'
        referrerPolicy='no-referrer'
      />
    </UnmountWhenCovered>
  );
}

/** A file, drawn by the app's file previewer. */
export function FileView({
  url,
  title,
  mimeType,
  size,
}: {
  url: string;
  title: string;
  mimeType?: string | undefined;
  size?: number | undefined;
}): ReactElement {
  const file = useMemo(
    () => previewFileFor({ source: url, name: title, mimeType, size }, API_BASE_URL),
    [url, title, mimeType, size],
  );
  return <FilePreview key={url} file={file} />;
}

export function MarkdownView({ url, title }: { url: string; title: string }): ReactElement {
  const { file, loading, error } = useRemoteFile(url, title, 'text/markdown');

  if (loading) return <Spinner />;
  if (error) return <Centered>Could not load this document.</Centered>;

  return (
    <div className='relative h-full min-h-0'>
      <ReadmeViewer source={file} fileName={title} notBrain />
    </div>
  );
}

export function HtmlDocView({
  url,
  title,
  inject,
  onFrame,
}: {
  url: string;
  title: string;
  inject?: string;
  onFrame?: (frame: HTMLIFrameElement | null) => void;
}): ReactElement {
  const { file, loading, error } = useRemoteFile(url, title, 'text/html');
  const [html, setHtml] = useState('');

  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    void file.text().then(text => {
      if (!cancelled) setHtml(text);
    });
    return () => {
      cancelled = true;
    };
  }, [file]);

  const source = useMemo(
    () =>
      framedHtml(
        inject
          ? html.includes('</body>')
            ? html.replace('</body>', `${inject}</body>`)
            : html + inject
          : html,
      ),
    [html, inject],
  );

  if (loading) return <Spinner />;
  if (error) return <Centered>Could not load this document.</Centered>;

  // Its scripts stop under full-page search, as leaving the page stopped them.
  return (
    <UnmountWhenCovered fallback={<div className='h-full w-full bg-background' />}>
      <iframe
        title={title}
        ref={onFrame}
        srcDoc={source}
        sandbox='allow-scripts allow-popups'
        referrerPolicy='no-referrer'
        className='h-full w-full border-0 bg-background'
      />
    </UnmountWhenCovered>
  );
}

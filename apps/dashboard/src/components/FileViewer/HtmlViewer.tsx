import React, { useEffect, useState, useCallback, memo } from 'react';
import { BaseViewerProps } from './utils';
import { HtmlFrame } from '../HtmlFrame/HtmlFrame';
import { readHtmlFile } from '../../utils/framedHtml';
import { UnmountWhenCovered } from '../../hooks/usePageCoverage';

const HtmlViewer: React.FC<BaseViewerProps> = memo(({ source }) => {
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadFile = useCallback(async (): Promise<void> => {
    if (!source) {
      setError('No file source provided');
      return;
    }

    setHtml(null);
    setError(null);

    try {
      if (source.size === 0) throw new Error('File is empty');
      setHtml(await readHtmlFile(source));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load HTML file');
    }
  }, [source]);

  useEffect(() => {
    void loadFile();
  }, [loadFile]);

  if (error) {
    return (
      <div className='flex items-center justify-center h-full min-h-[200px]'>
        <div className='bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 max-w-md text-center'>
          <p className='text-red-800 dark:text-red-200 font-semibold mb-2'>
            Unable to display file
          </p>
          <p className='text-red-600 dark:text-red-300 text-sm mb-3'>{error}</p>
          <button
            onClick={() => void loadFile()}
            className='px-3 py-1 bg-red-600 text-white text-sm rounded hover:bg-red-700 transition-colors'
            data-track-category='FileViewer'
            data-track-name='RetryLoadHtml'
            data-ph-capture-attribute-track-id='retry_load_html'
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  // Its scripts stop under full-page search, as leaving the page stopped them.
  return (
    <UnmountWhenCovered fallback={<div className='w-full h-full bg-white' />}>
      <HtmlFrame
        html={html}
        inlineImages
        title='HTML Document'
        className='w-full h-full border-0 bg-white'
        style={{ minHeight: '100%' }}
        fallback={
          <div className='flex items-center justify-center h-full min-h-[200px]'>
            <div className='text-center'>
              <div className='animate-spin rounded-full h-8 w-8 border-b-2 border-action-primary mx-auto mb-3'></div>
              <p className='text-muted-foreground dark:text-muted text-sm'>Loading HTML file...</p>
            </div>
          </div>
        }
      />
    </UnmountWhenCovered>
  );
});

HtmlViewer.displayName = 'HtmlViewer';

export default HtmlViewer;

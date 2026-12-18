import React, { useContext, useState } from 'react';
import { File } from '@pierre/diffs/react';
import { Code, CopyCopied, CopyDefault } from '@xyne/icons';
import type { CodeProps, FlowComponent } from '@xyne/shared';
import { useCopyButton } from '../../../hooks/useCopyButton';
import { useFlow } from '../FlowContext';
import { CARD_ICON_BUTTON, CardFoldToggle, CardHeader, CardShell } from './cardPrimitives';
import { cn } from '../../../utils/classNames';
import { DIFFS_TYPOGRAPHY, useDiffsTheme } from './useDiffsTheme';
import { ArtifactRenderBoundary } from './ArtifactRenderBoundary';
import { InsideWidgetPreviewContext, WidgetPreview } from './WidgetPreview';

const COLLAPSED_LINES = 12;

export const CodeNode: React.FC<{ node: FlowComponent; children?: React.ReactNode }> = ({
  node,
}) => {
  const props = node.props as CodeProps | undefined;
  const { copied, copy } = useCopyButton();
  const themeOptions = useDiffsTheme();
  const { conversationId } = useFlow();
  // A copy of this card lives inside its own widget-preview thread panel; hide the
  // Maximize there so it can't open a nested preview.
  const insidePreview = useContext(InsideWidgetPreviewContext);
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);

  if (!props?.code) return null;
  const { code, language } = props;
  const lineCount = code.replace(/\n+$/, '').split('\n').length;
  const foldable = lineCount > COLLAPSED_LINES;

  const fileView = (
    <ArtifactRenderBoundary fallbackText={code}>
      <File
        file={{ name: 'snippet', contents: code, ...(language ? { lang: language } : {}) }}
        options={{
          ...themeOptions,
          disableFileHeader: true,
          disableLineNumbers: true,
          overflow: 'scroll',
        }}
        disableWorkerPool
      />
    </ArtifactRenderBoundary>
  );

  return (
    <CardShell style={node.style}>
      <CardHeader
        className='px-4 py-2.5'
        icon={<Code size={16} aria-label='Code' />}
        title='Code'
        meta={language}
        actions={
          <button
            type='button'
            onClick={() => copy(code)}
            aria-label={copied ? 'Copied' : 'Copy code'}
            className={CARD_ICON_BUTTON}
            data-track-category='CODE_ARTIFACT'
            data-track-name='COPY_CODE'
          >
            {copied ? (
              <CopyCopied size={16} className='shrink-0' />
            ) : (
              <CopyDefault size={16} className='shrink-0' />
            )}
          </button>
        }
        onExpand={insidePreview ? undefined : (): void => setExpanded(true)}
        expandAriaLabel='Expand code'
        trackCategory='CODE_ARTIFACT'
        trackName='EXPAND_CODE'
      />

      <div
        className={cn(
          'border-t border-border',
          DIFFS_TYPOGRAPHY,
          foldable && !showAll ? 'max-h-[256px] overflow-hidden' : 'max-h-[560px] overflow-auto',
        )}
      >
        {fileView}
      </div>
      {foldable && (
        <CardFoldToggle
          expanded={showAll}
          onToggle={() => setShowAll(open => !open)}
          collapsedLabel={`Show all ${lineCount} lines`}
          trackCategory='CODE_ARTIFACT'
        />
      )}

      <WidgetPreview
        open={expanded}
        onOpenChange={setExpanded}
        idPrefix='code-preview'
        label='Code'
        title={language ? `${language} snippet` : 'Code snippet'}
        description='Code snippet'
        conversationId={conversationId ?? undefined}
        tracking={{ category: 'CODE_ARTIFACT', closeName: 'CLOSE_CODE_PREVIEW' }}
      >
        <div className={cn('overflow-auto rounded-xl border border-border', DIFFS_TYPOGRAPHY)}>
          {fileView}
        </div>
      </WidgetPreview>
    </CardShell>
  );
};

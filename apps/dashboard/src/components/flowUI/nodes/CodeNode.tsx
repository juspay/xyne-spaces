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
import { expandIntoPanel } from './panelExpand';
import {
  CODE_COLLAPSED_BODY_HEIGHT,
  CODE_COLLAPSED_LINES,
  CODE_EXPANDED_BODY_HEIGHT,
} from './codeNodeLayout';

const CodeFileView: React.FC<{ code: string; language?: string | undefined }> = ({
  code,
  language,
}) => {
  const themeOptions = useDiffsTheme();
  return (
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
};

export const CodeNode: React.FC<{ node: FlowComponent; children?: React.ReactNode }> = ({
  node,
}) => {
  const props = node.props as CodeProps | undefined;
  const { copied, copy } = useCopyButton();
  const flow = useFlow();
  const { conversationId } = flow;
  // A copy of this card lives inside its own widget-preview thread panel; hide the
  // Maximize there so it can't open a nested preview.
  const insidePreview = useContext(InsideWidgetPreviewContext);
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);

  if (!props?.code) return null;
  const { code, language } = props;
  const lineCount = code.replace(/\n+$/, '').split('\n').length;
  const foldable = lineCount > CODE_COLLAPSED_LINES;

  const fileView = <CodeFileView code={code} language={language} />;
  const previewTitle = language ? `${language} snippet` : 'Code snippet';
  const previewBody = (
    <div className={cn('overflow-auto rounded-xl border border-border', DIFFS_TYPOGRAPHY)}>
      <CodeFileView code={code} language={language} />
    </div>
  );
  const expand = (): void =>
    expandIntoPanel(
      flow,
      { nodeId: node.id, kind: 'code', title: previewTitle, render: () => previewBody },
      () => setExpanded(true),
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
        onExpand={insidePreview ? undefined : expand}
        expandAriaLabel='Expand code'
        trackCategory='CODE_ARTIFACT'
        trackName='EXPAND_CODE'
      />

      <div
        className={cn(
          'border-t border-border',
          DIFFS_TYPOGRAPHY,
          foldable && !showAll ? 'overflow-hidden' : 'overflow-auto',
        )}
        style={{
          maxHeight: foldable && !showAll ? CODE_COLLAPSED_BODY_HEIGHT : CODE_EXPANDED_BODY_HEIGHT,
        }}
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
        title={previewTitle}
        description='Code snippet'
        conversationId={conversationId ?? undefined}
        tracking={{ category: 'CODE_ARTIFACT', closeName: 'CLOSE_CODE_PREVIEW' }}
      >
        {previewBody}
      </WidgetPreview>
    </CardShell>
  );
};

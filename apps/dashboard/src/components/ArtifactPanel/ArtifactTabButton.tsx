import { useEffect, useRef, type MouseEvent, type ReactElement } from 'react';
import {
  File,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Globe,
  Image,
  SquarePen,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { queries } from '../../zero/queries';
import { hostOf } from '../../utils/browserAddress';
import { cn } from '../../utils/classNames';
import { APP_NO_DRAG_STYLE } from '../../utils/electronApp';
import type { Canvas } from '../Canvas/Canvas.types';
import {
  activateArtifactTab,
  closeArtifactTab,
  type ArtifactTab,
  type AttachmentTab,
} from './artifactPanelStore';

interface TabLabel {
  title: string;
  icon: LucideIcon;
}

const SPREADSHEET_PATTERN = /spreadsheet|excel|csv|tab-separated/;
const CODE_PATTERN = /javascript|typescript|json|xml|yaml|x-sh|markdown|html/;

const iconForMimeType = (mimeType: string): LucideIcon => {
  if (mimeType.startsWith('image/')) return Image;
  if (mimeType.startsWith('video/')) return Film;
  if (SPREADSHEET_PATTERN.test(mimeType)) return FileSpreadsheet;
  if (CODE_PATTERN.test(mimeType)) return FileCode2;
  if (mimeType === 'application/pdf' || mimeType.includes('word') || mimeType.startsWith('text/')) {
    return FileText;
  }
  return File;
};

const attachmentLabel = (tab: AttachmentTab): TabLabel => {
  const current = tab.attachments[tab.index];
  return {
    title: current?.fileName || 'File',
    icon: iconForMimeType(current?.mimeType ?? ''),
  };
};

const useCanvasLabel = (canvasId: string): TabLabel => {
  const [row] = useCachedQuery(queries.getCanvas({ canvasId }));
  const canvas = row as unknown as Canvas | undefined;
  return { title: canvas?.title || 'Untitled Canvas', icon: SquarePen };
};

const TabLabelContent = ({ title, icon }: TabLabel): ReactElement => {
  const Icon = icon;
  return (
    <>
      <Icon size={16} className='shrink-0' aria-hidden='true' />
      <span className='truncate text-sm font-medium tracking-[-0.28px]'>{title}</span>
    </>
  );
};

const CanvasTabLabel = ({ canvasId }: { canvasId: string }): ReactElement => (
  <TabLabelContent {...useCanvasLabel(canvasId)} />
);

const renderLabel = (tab: ArtifactTab): ReactElement => {
  switch (tab.kind) {
    case 'attachment':
      return <TabLabelContent {...attachmentLabel(tab)} />;
    case 'canvas':
      return <CanvasTabLabel canvasId={tab.canvasId} />;
    case 'web':
      return (
        <TabLabelContent title={hostOf(tab.location ?? undefined) || 'New tab'} icon={Globe} />
      );
  }
};

const TAB_MOVES: Readonly<Record<string, (index: number, count: number) => number>> = {
  ArrowLeft: (index, count) => (index - 1 + count) % count,
  ArrowRight: (index, count) => (index + 1) % count,
  Home: () => 0,
  End: (_index, count) => count - 1,
};

const moveToSiblingTab = (from: HTMLElement, key: string): boolean => {
  const move = TAB_MOVES[key];
  if (!move) return false;
  const tabs = Array.from(
    from.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [],
  );
  const target = tabs[move(tabs.indexOf(from), tabs.length)];
  const targetId = target?.dataset['tabId'];
  if (!target || !targetId || target === from) return true;
  activateArtifactTab(targetId);
  target.focus();
  return true;
};

interface ArtifactTabButtonProps {
  tab: ArtifactTab;
  isActive: boolean;
}

export const ArtifactTabButton = ({ tab, isActive }: ArtifactTabButtonProps): ReactElement => {
  const tabRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isActive) tabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [isActive]);

  const handleAuxClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.button !== 1) return;
    event.preventDefault();
    closeArtifactTab(tab.id);
  };

  return (
    <div
      ref={tabRef}
      role='tab'
      aria-selected={isActive}
      tabIndex={isActive ? 0 : -1}
      data-tab-id={tab.id}
      onClick={() => activateArtifactTab(tab.id)}
      onAuxClick={handleAuxClick}
      data-track-category='ARTIFACT_PANEL'
      data-track-name='SWITCH_TAB'
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activateArtifactTab(tab.id);
          return;
        }
        if (moveToSiblingTab(event.currentTarget, event.key)) event.preventDefault();
      }}
      style={APP_NO_DRAG_STYLE}
      className={cn(
        'group flex items-center gap-1.5 h-7 max-w-48 min-w-0 shrink-0 pl-2 rounded-lg cursor-pointer select-none transition-colors duration-100',
        isActive
          ? 'bg-muted text-foreground pr-1'
          : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground pr-2 hover:pr-1',
      )}
    >
      {renderLabel(tab)}
      <button
        type='button'
        aria-label='Close tab'
        title='Close tab'
        data-track-category='ARTIFACT_PANEL'
        data-track-name='CLOSE_TAB'
        onClick={event => {
          event.stopPropagation();
          closeArtifactTab(tab.id);
        }}
        className={cn(
          'h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-foreground/10',
          isActive ? 'inline-flex' : 'hidden group-hover:inline-flex',
        )}
      >
        <X className='h-3 w-3' />
      </button>
    </div>
  );
};

import { useCallback, useEffect, useMemo, useRef, type ReactElement, type ReactNode } from 'react';
import { Maximize2, Minimize2, PanelRightClose, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import { useKeptAlive } from '../InAppBrowser';
import { cn } from '../../utils/classNames';
import { APP_DRAG_STYLE, APP_NO_DRAG_STYLE, isElectronApp } from '../../utils/electronApp';
import { isMac } from '../../hooks/usePlatform';
import { AddArtifactMenu } from './AddArtifactMenu';
import { ArtifactTabButton } from './ArtifactTabButton';
import { ArtifactTabContent } from './ArtifactTabContent';
import { ArtifactWebTab } from './ArtifactWebTab';
import {
  closeArtifactPanel,
  setArtifactPanelCollapsed,
  setArtifactPanelExpanded,
  useArtifactPanelState,
} from './artifactPanelStore';

const reservesTrafficLights = isElectronApp() && isMac() === true;

const ToolbarButton = ({
  label,
  trackName,
  onClick,
  children,
}: {
  label: string;
  trackName: string;
  onClick: () => void;
  children: ReactNode;
}): ReactElement => (
  <Tooltip content={label} side='bottom'>
    <Button
      variant='ghost'
      size='default'
      aria-label={label}
      onClick={onClick}
      data-track-category='ARTIFACT_PANEL'
      data-track-name={trackName}
      style={APP_NO_DRAG_STYLE}
      className='h-7 w-7 rounded-lg text-muted-foreground hover:text-foreground'
    >
      {children}
    </Button>
  </Tooltip>
);

export const ArtifactPanel = (): ReactElement | null => {
  const { tabs, activeTabId, expanded } = useArtifactPanelState();
  const activeTab = tabs.find(tab => tab.id === activeTabId) ?? null;
  const webTabIds = useMemo(
    () => tabs.filter(tab => tab.kind === 'web').map(tab => tab.id),
    [tabs],
  );
  const playingWebTabs = useRef(new Set<string>());
  const isWebTabPlaying = useCallback((id: string): boolean => playingWebTabs.current.has(id), []);
  const aliveWebTabs = useKeptAlive(
    webTabIds,
    activeTab?.kind === 'web' ? activeTab.id : null,
    isWebTabPlaying,
  );

  useEffect(() => {
    const open = new Set(webTabIds);
    playingWebTabs.current.forEach(id => {
      if (!open.has(id)) playingWebTabs.current.delete(id);
    });
  }, [webTabIds]);

  if (!activeTab) return null;

  return (
    <div
      data-component='ArtifactPanel'
      className='flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-background'
    >
      <div
        style={APP_DRAG_STYLE}
        className={cn(
          'flex shrink-0 items-center justify-between gap-6 pl-2 pr-3 py-3',
          expanded && reservesTrafficLights && 'pl-24 in-data-fs:pl-2',
        )}
      >
        <div className='flex flex-1 min-w-0 items-center gap-1'>
          <div
            role='tablist'
            aria-label='Open artifacts'
            className='flex min-w-0 items-center gap-0.5 overflow-x-auto no-scrollbar'
          >
            {tabs.map(tab => (
              <ArtifactTabButton key={tab.id} tab={tab} isActive={tab.id === activeTab.id} />
            ))}
          </div>
          <AddArtifactMenu />
        </div>
        <div className='flex shrink-0 items-center gap-1'>
          <ToolbarButton
            label={expanded ? 'Restore panel' : 'Expand to full window'}
            trackName={expanded ? 'RESTORE_PANEL' : 'EXPAND_PANEL'}
            onClick={() => setArtifactPanelExpanded(!expanded)}
          >
            {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </ToolbarButton>
          <ToolbarButton
            label='Collapse panel'
            trackName='COLLAPSE_PANEL'
            onClick={() => setArtifactPanelCollapsed(true)}
          >
            <PanelRightClose size={16} />
          </ToolbarButton>
          <ToolbarButton
            label='Close all tabs'
            trackName='CLOSE_PANEL'
            onClick={closeArtifactPanel}
          >
            <X size={16} />
          </ToolbarButton>
        </div>
      </div>
      <div className='relative flex-1 min-h-0'>
        {tabs.map(tab =>
          tab.kind === 'web' && (tab.id === activeTab.id || aliveWebTabs.has(tab.id)) ? (
            <div
              key={tab.id}
              role='tabpanel'
              className={cn('absolute inset-0', tab.id !== activeTab.id && 'hidden')}
            >
              <ArtifactWebTab
                tab={tab}
                isActive={tab.id === activeTab.id}
                onPlayingChange={playing => {
                  if (playing) playingWebTabs.current.add(tab.id);
                  else playingWebTabs.current.delete(tab.id);
                }}
              />
            </div>
          ) : null,
        )}
        {activeTab.kind !== 'web' && (
          <div key={activeTab.id} role='tabpanel' className='absolute inset-0'>
            <ArtifactTabContent tab={activeTab} isExpanded={expanded} />
          </div>
        )}
      </div>
    </div>
  );
};

import { Suspense, useRef, useState, type ReactElement } from 'react';
import { useOutlet } from 'react-router-dom';
import { SidebarMenu } from '@xyne/icons';
import { Button } from '../../components/ui/Button/Button';
import {
  Panel,
  ResizableGroup,
  Separator,
  type PanelImperativeHandle,
  type PanelSize,
} from '../../components/ui/Resizable/Resizable';
import { cn } from '../../utils/classNames';
import { OatsSidebar } from './OatsSidebar';

/**
 * Xyne Oats: recordings made over a WebSocket, without a LiveKit room
 * (docs/oats-recording-without-livekit-plan.md). One screen: the recordings list in a
 * sidebar and the open recording beside it (child routes: home, `:recordingId`).
 */
export default function OatsScreen(): ReactElement {
  const sidebarPanelRef = useRef<PanelImperativeHandle>(null);
  const [collapsed, setCollapsed] = useState(false);
  const outlet = useOutlet();

  // Toggle from the panel's real state, so a drag-to-collapse can't desync it.
  const toggleSidebar = (): void => {
    const panel = sidebarPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.expand();
    else panel.collapse();
  };

  return (
    <div className='relative h-full overflow-hidden' data-component='OatsScreen'>
      <ResizableGroup
        orientation='horizontal'
        className='flex h-full align-top'
        autoSaveId='oats-panel-layout'
      >
        <Panel
          id='sidebar'
          panelRef={sidebarPanelRef}
          defaultSize={280}
          minSize={220}
          maxSize={420}
          groupResizeBehavior='preserve-pixel-size'
          collapsible
          collapsedSize={0}
          onResize={(size: PanelSize) => setCollapsed(size.inPixels === 0)}
        >
          <aside id='oats-sidebar' aria-label='Xyne Oats sidebar' className='h-full w-full'>
            <OatsSidebar onToggleCollapse={toggleSidebar} />
          </aside>
        </Panel>

        <Separator className='group flex w-[2px] cursor-col-resize items-center justify-center transition-colors'>
          <div className='h-full w-[2px] bg-transparent group-hover:bg-primary group-active:bg-primary' />
        </Separator>

        <Panel defaultSize='80%' minSize='30%' id='main'>
          <main className='relative flex h-full flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-background'>
            {collapsed && (
              <Button
                variant='ghost'
                size='iconSm'
                onClick={toggleSidebar}
                aria-label='Expand sidebar'
                title='Expand sidebar'
                aria-controls='oats-sidebar'
                className='absolute left-3 top-3 z-10 hidden size-8 rounded-2xl text-secondary-foreground hover:bg-secondary md:inline-flex'
                data-track-category='Oats'
                data-track-name='toggle_sidebar'
              >
                <SidebarMenu size={16} aria-hidden='true' />
              </Button>
            )}
            <div className={cn('flex min-h-0 flex-1 flex-col', collapsed && 'md:pl-12')}>
              <Suspense fallback={null}>{outlet}</Suspense>
            </div>
          </main>
        </Panel>
      </ResizableGroup>
    </div>
  );
}

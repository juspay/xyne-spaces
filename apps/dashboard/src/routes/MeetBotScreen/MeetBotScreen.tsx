import { Suspense, useRef, useState, type ComponentType, type ReactElement } from 'react';
import { useLocation, useNavigate, useOutlet } from 'react-router-dom';
import { useSelector } from '@xstate/react';
import {
  CalendarEvent,
  ChatPlus,
  ClockDefault,
  HomeDefault,
  ListCheck,
  SidebarMenu,
  type PikaIconProps,
} from '@xyne/icons';
import { isAIOnboardingActive } from '../../contexts/AIOnboardingContext';
import { xyneCalendarActor } from '../../machines/xyneCalendarMachine';
import {
  Panel,
  ResizableGroup,
  Separator,
  type PanelImperativeHandle,
  type PanelSize,
} from '../../components/ui/Resizable/Resizable';
import AppNavigator from '../../components/AppNavigator/AppNavigator';
import { Button } from '../../components/ui/Button/Button';
import { usePlatform } from '../../hooks/usePlatform';
import { cn } from '../../utils/classNames';
import { useMeetNotetakerEnabled } from '../CallHistoryScreen/MeetNotetakerDialog';
import { AddToMeeting } from './AddToMeeting';
import { LockedAgentContext } from '../../hooks/useSelectedAgent';
import { MeetBotChatHistory } from './MeetBotChatHistory';

// Ask AI's agent for now; switch to a `meet-bot` agent once the backend has one.
const ASK_AI_AGENT = { slug: null };

const IconButton = ({
  icon: Icon,
  label,
  onClick,
  trackName,
  className,
  ...aria
}: {
  icon: ComponentType<PikaIconProps>;
  label: string;
  onClick: () => void;
  trackName: string;
  className?: string;
  'aria-controls'?: string;
}): ReactElement => (
  <Button
    variant='ghost'
    size='iconSm'
    onClick={onClick}
    aria-label={label}
    title={label}
    {...aria}
    className={cn(
      'group size-7 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground active:scale-[0.96] motion-reduce:active:scale-100',
      className,
    )}
    data-track-category='meet-bot'
    data-track-name={trackName}
  >
    {/* Contrast on hover only where hover exists — touch would leave it stuck. */}
    <Icon size={16} aria-hidden='true' className='[@media(hover:hover)]:group-hover:hidden' />
    <Icon
      size={16}
      aria-hidden='true'
      variant='Contrast'
      className='hidden [@media(hover:hover)]:group-hover:block'
    />
  </Button>
);

const SidebarAction = ({
  icon: Icon,
  label,
  onClick,
  trackName,
  pressed,
}: {
  icon: ComponentType<PikaIconProps>;
  label: string;
  onClick: () => void;
  trackName: string;
  pressed?: boolean;
}): ReactElement => (
  <Button
    variant='ghost'
    size='inline'
    onClick={onClick}
    {...(pressed !== undefined && { 'aria-pressed': pressed })}
    className={cn(
      'w-full gap-3 rounded-[10px] px-3 py-1.5 tracking-[-0.14px] text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
      pressed && 'bg-sidebar-accent text-sidebar-accent-foreground',
    )}
    data-track-category='meet-bot'
    data-track-name={trackName}
  >
    <Icon aria-hidden='true' variant={pressed ? 'Contrast' : 'Stroke'} />
    <span className='min-w-0 flex-1 truncate text-left'>{label}</span>
  </Button>
);

const MeetBotSidebar = ({
  onToggleCollapse,
  onNewChat,
}: {
  onToggleCollapse: () => void;
  onNewChat: () => void;
}): ReactElement => {
  const { isMobile } = usePlatform();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const page = (path: string): { pressed: boolean; onClick: () => void } => ({
    pressed: pathname.endsWith(`/oats/${path}`),
    onClick: () => void navigate(path),
  });
  const notetakerEnabled = useMeetNotetakerEnabled();
  const calendarOpen = useSelector(xyneCalendarActor, state => state.matches('open'));
  const toggleCalendar = (): void => {
    if (isAIOnboardingActive()) return;
    xyneCalendarActor.send({ type: calendarOpen ? 'CLOSE' : 'OPEN' });
  };

  return (
    <div className={cn('flex h-full w-full flex-col', isMobile && 'bg-sidebar')}>
      <div className='h-[52px] w-full shrink-0'>
        <AppNavigator />
      </div>
      <div className='flex min-h-0 flex-1 flex-col gap-3 border-t border-sidebar-border-muted px-3 pb-12 pt-3 sm:pb-3'>
        <div className='flex shrink-0 items-center justify-between gap-2 px-3 py-1'>
          <h2 className='truncate text-base font-bold leading-7 tracking-[-0.32px] text-sidebar-accent-foreground'>
            Xyne Oats
          </h2>
          <IconButton
            icon={SidebarMenu}
            label='Collapse sidebar'
            onClick={onToggleCollapse}
            trackName='TOGGLE_DESKTOP_SIDEBAR'
            aria-controls='meet-bot-sidebar'
            className='hidden md:inline-flex rounded-lg'
          />
        </div>
        <nav className='flex shrink-0 flex-col gap-1'>
          <SidebarAction icon={HomeDefault} label='Home' trackName='open-home' {...page('home')} />
          <SidebarAction
            icon={ClockDefault}
            label='Past calls'
            trackName='open-past-calls'
            {...page('past-calls')}
          />
          <SidebarAction icon={ListCheck} label='Tasks' trackName='open-tasks' {...page('tasks')} />
          <SidebarAction
            icon={ChatPlus}
            label='New chat'
            onClick={onNewChat}
            trackName='chat-new'
          />
          <SidebarAction
            icon={CalendarEvent}
            label='Calendar'
            pressed={calendarOpen}
            onClick={toggleCalendar}
            trackName='TOGGLE_CALENDAR_SIDEBAR'
          />
          {notetakerEnabled && <AddToMeeting />}
        </nav>
        <div className='no-scrollbar min-h-0 flex-1 overflow-y-auto'>
          <MeetBotChatHistory />
        </div>
      </div>
    </div>
  );
};

// `corner-shape` gives a squircle where supported; elsewhere a plain rounded square.
const FLOATING_ACTION =
  'size-8 rounded-2xl hover:bg-secondary text-secondary-foreground [corner-shape:squircle]';

export default function MeetBotScreen(): ReactElement {
  const sidebarPanelRef = useRef<PanelImperativeHandle>(null);
  const [collapsed, setCollapsed] = useState(false);
  const outlet = useOutlet();
  const navigate = useNavigate();
  const newChat = (): void => void navigate('chat/new');

  // Toggle from the panel's real state, so a drag-to-collapse can't desync it.
  const toggleSidebar = (): void => {
    const panel = sidebarPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.expand();
    else panel.collapse();
  };

  return (
    <LockedAgentContext.Provider value={ASK_AI_AGENT}>
      <div className='relative h-full overflow-hidden' data-component='MeetBotScreen'>
        <ResizableGroup
          orientation='horizontal'
          className='flex h-full align-top'
          autoSaveId='meet-bot-panel-layout'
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
            <aside id='meet-bot-sidebar' aria-label='Xyne Oats sidebar' className='h-full w-full'>
              <MeetBotSidebar onToggleCollapse={toggleSidebar} onNewChat={newChat} />
            </aside>
          </Panel>

          <Separator className='group flex w-[2px] cursor-col-resize items-center justify-center transition-colors'>
            <div className='h-full w-[2px] bg-transparent group-hover:bg-primary group-active:bg-primary' />
          </Separator>

          <Panel defaultSize='80%' minSize='30%' id='main'>
            <main className='relative flex h-full flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-background'>
              {collapsed && (
                <div className='absolute left-3 top-3 z-10 hidden gap-1 sm:left-4 md:flex'>
                  <IconButton
                    icon={SidebarMenu}
                    label='Expand sidebar'
                    onClick={toggleSidebar}
                    trackName='TOGGLE_DESKTOP_SIDEBAR'
                    aria-controls='meet-bot-sidebar'
                    className={FLOATING_ACTION}
                  />
                  <IconButton
                    icon={ChatPlus}
                    label='New chat'
                    onClick={newChat}
                    trackName='chat-new'
                    className={FLOATING_ACTION}
                  />
                </div>
              )}
              {/* Beside the two floating buttons, not under them, so a page's header shares their row. */}
              <div className={cn('flex min-h-0 flex-1 flex-col', collapsed && 'md:pl-18')}>
                {/* Local Suspense so loading the code-split page doesn't blank the sidebar. */}
                <Suspense fallback={null}>{outlet}</Suspense>
              </div>
            </main>
          </Panel>
        </ResizableGroup>
      </div>
    </LockedAgentContext.Provider>
  );
}

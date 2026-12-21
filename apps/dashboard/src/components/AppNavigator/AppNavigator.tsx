import { ReactElement, useEffect, useRef, useState } from 'react';
import { useSelector } from '@xstate/react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, SearchBig } from '@xyne/icons';
import { invokeShortcut } from '../../shortcuts';
import { ShortcutTooltip } from '../ui/ShortcutTooltip';
import { cn } from '../../utils/classNames';
import { APP_DRAG_STYLE, APP_NO_DRAG_STYLE, isElectronApp } from '../../utils/electronApp';
import { isMac } from '../../hooks/usePlatform';
import { roomActor } from '../../machines/roomMachine';
import { Button } from '@/components/ui/Button';

const IS_ELECTRON_MAC = isElectronApp() && isMac() === true;

const getHistoryIndex = (): number => {
  const historyState = window.history.state as { idx?: unknown } | null;
  const index = historyState?.idx;
  return typeof index === 'number' ? index : 0;
};

/**
 * Top-bar navigation cluster: history back/forward and the global (cmd+k) search.
 * Matches the Agent Hub navigator frame — back and forward sit adjacent, with the
 * search button separated to the right.
 */
const AppNavigator = (): ReactElement => {
  const navigate = useNavigate();
  const location = useLocation();
  const [historyIndex, setHistoryIndex] = useState(getHistoryIndex);
  const maxHistoryIndexRef = useRef(historyIndex);
  const shouldHideForFullCall = useSelector(
    roomActor,
    state => state.matches('connected') && state.context.viewMode === 'full',
  );

  useEffect(() => {
    const nextHistoryIndex = getHistoryIndex();
    maxHistoryIndexRef.current = Math.max(maxHistoryIndexRef.current, nextHistoryIndex);
    setHistoryIndex(nextHistoryIndex);
  }, [location.key]);

  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex < maxHistoryIndexRef.current;

  const handleGoBack = (): void => {
    if (canGoBack) {
      void navigate(-1);
    }
  };

  const handleGoForward = (): void => {
    if (canGoForward) {
      void navigate(1);
    }
  };

  if (shouldHideForFullCall) {
    return <></>;
  }

  return (
    <div
      className={cn(
        'h-full w-full flex items-center justify-between gap-2 px-4',
        IS_ELECTRON_MAC && 'pl-7',
      )}
      style={APP_DRAG_STYLE}
    >
      <div className='flex items-center' style={APP_NO_DRAG_STYLE}>
        <ShortcutTooltip label='Back' shortcut='global.goBack' side='bottom'>
          <Button
            variant='ghost'
            size='iconSm'
            type='button'
            aria-label='Back'
            onClick={handleGoBack}
            disabled={!canGoBack}
            className='size-7 disabled:pointer-events-auto disabled:cursor-not-allowed'
            data-track-category='APP_NAVIGATOR'
            data-track-name='GO_BACK'
          >
            <ArrowLeft size={16} />
          </Button>
        </ShortcutTooltip>
        <ShortcutTooltip label='Forward' shortcut='global.goForward' side='bottom'>
          <Button
            variant='ghost'
            size='iconSm'
            type='button'
            aria-label='Forward'
            onClick={handleGoForward}
            disabled={!canGoForward}
            className='size-7 disabled:pointer-events-auto disabled:cursor-not-allowed'
            data-track-category='APP_NAVIGATOR'
            data-track-name='GO_FORWARD'
          >
            <ArrowRight size={16} />
          </Button>
        </ShortcutTooltip>
      </div>
      <div className='flex items-center' style={APP_NO_DRAG_STYLE}>
        <ShortcutTooltip label='Search' shortcut='global.search' side='bottom'>
          <Button
            variant='ghost'
            size='iconSm'
            type='button'
            aria-label='Search'
            onClick={() => invokeShortcut('mod+k')}
            className='size-7'
            data-track-category='APP_NAVIGATOR'
            data-track-name='OPEN_SEARCH'
          >
            <SearchBig size={16} />
          </Button>
        </ShortcutTooltip>
      </div>
    </div>
  );
};

export default AppNavigator;

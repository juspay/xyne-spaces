import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  ExternalLink,
  Globe,
  Link2,
  Minus,
  MoreHorizontal,
  Plus,
  Search,
  ZoomIn,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  BrowserToolbar,
  DownloadsButton,
  FindBar,
  IDLE_PAGE,
  ToolbarButton,
  ask,
  desktopHistory,
  preconnect,
  useFindInPage,
  zoomPage,
  type FindControl,
  type PageLive,
  type WebviewElement,
  type ZoomStep,
} from '../InAppBrowser';
import { EmbeddedBrowser } from '../workspaceItems/EmbeddedBrowser';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { useScope, useShortcutById } from '../../shortcuts';
import { hostOf } from '../../utils/browserAddress';
import { isMac } from '../../hooks/usePlatform';
import { useHasFocusWithin } from '../../hooks/useHasFocusWithin';
import type { ElectronWebviewElement } from '../../types/electron';
import { navigateWebTab, setWebTabLocation, type ArtifactTab } from './artifactPanelStore';

const TRACK = 'ARTIFACT_PANEL';
const MENU_ITEM = 'gap-2.5 rounded-md px-2.5 py-1.5 text-[13px]';
const MENU_ICON = 'size-4 text-muted-foreground';
const MOD = isMac() === true ? '⌘' : 'Ctrl+';

type WebTab = Extract<ArtifactTab, { kind: 'web' }>;

const asPage = (view: ElectronWebviewElement | null): WebviewElement | null =>
  view as unknown as WebviewElement | null;

const BrowseEmptyState = (): ReactElement => (
  <div className='flex h-full flex-col items-center justify-center gap-3 px-8 text-center'>
    <Globe className='h-9 w-9 text-muted-foreground' strokeWidth={1.5} aria-hidden='true' />
    <div className='space-y-1'>
      <p className='text-sm font-medium text-foreground'>Browse the web</p>
      <p className='max-w-xs text-sm text-muted-foreground'>
        Type a URL or a search in the address bar above. Pages open here, next to your conversation.
      </p>
    </div>
  </div>
);

export const ArtifactWebTab = ({
  tab,
  isActive,
  onPlayingChange,
}: {
  tab: WebTab;
  isActive: boolean;
  onPlayingChange: (playing: boolean) => void;
}): ReactElement => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const hasKeyboard = useHasFocusWithin(rootRef);
  const pageRef = useRef<WebviewElement | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const [live, setLive] = useState<PageLive>(IDLE_PAGE);
  const [zoom, setZoom] = useState(1);
  const [navigation, setNavigation] = useState({ canGoBack: false, canGoForward: false });
  const pageKey = `${tab.id}:${tab.navigation}`;
  const url = tab.location ?? '';
  const isWebPage = /^https?:/.test(url);

  const syncNavigation = useCallback((): void => {
    const page = pageRef.current;
    setNavigation({
      canGoBack: page ? ask(() => page.canGoBack(), false) : false,
      canGoForward: page ? ask(() => page.canGoForward(), false) : false,
    });
  }, []);

  useEffect(() => {
    syncNavigation();
  }, [live.loading, syncNavigation]);

  useEffect(() => {
    setZoom(live.zoom);
  }, [live.zoom]);

  const runOnPage = (action: (page: WebviewElement) => void): void => {
    const page = pageRef.current;
    if (page) ask(() => action(page), undefined);
  };

  const findControl = useMemo<FindControl>(
    () => ({
      find: (_pageKey, text, forward, step): void => {
        const page = pageRef.current;
        if (page) ask(() => page.findInPage(text, { forward, findNext: !step }), 0);
      },
      stop: (): void => {
        const page = pageRef.current;
        if (page) ask(() => page.stopFindInPage('clearSelection'), undefined);
      },
    }),
    [],
  );
  const find = useFindInPage(findControl, pageKey);

  const focusAddress = useCallback((): void => {
    requestAnimationFrame(() => addressRef.current?.focus());
  }, []);

  useEffect(() => {
    if (isActive && !tab.url) focusAddress();
  }, [isActive, tab.url, focusAddress]);

  const keysActive = isActive && hasKeyboard;
  useScope('sdlc-browser', keysActive);
  useShortcutById('browser.find', find.open, { enabled: keysActive && isWebPage });
  useShortcutById('browser.focusAddress', focusAddress, { enabled: keysActive });

  const openFind = find.open;
  const canFindFromPage = keysActive && isWebPage;
  useEffect(() => {
    if (!canFindFromPage) return undefined;
    const api = window.electronAPI;
    return api?.onBrowserFindInPage?.(() => {
      if (!pageRef.current || pageRef.current !== document.activeElement) return;
      void api.focusHostWebContents?.();
      openFind();
    });
  }, [canFindFromPage, openFind]);

  const go = (target: string): void => {
    const page = pageRef.current;
    if (tab.url && page) {
      void ask(() => page.loadURL(target), Promise.resolve()).catch(() => undefined);
      return;
    }
    navigateWebTab(tab.id, target);
  };

  const changeZoom = (step: ZoomStep): void => {
    const page = pageRef.current;
    if (page) setZoom(zoomPage(page, step));
  };

  const copyLink = (): void => {
    void navigator.clipboard
      .writeText(url)
      .then(() => toast.success('Link copied'))
      .catch(() => toast.error('Could not copy the link'));
  };

  return (
    <div ref={rootRef} className='flex h-full flex-col bg-background'>
      <BrowserToolbar
        url={url}
        loading={live.loading}
        canGoBack={navigation.canGoBack}
        canGoForward={navigation.canGoForward}
        onBack={() => runOnPage(page => page.goBack())}
        onForward={() => runOnPage(page => page.goForward())}
        onReload={() => runOnPage(page => page.reload())}
        onStop={() => runOnPage(page => page.stop())}
        onGo={go}
        addressRef={addressRef}
        history={desktopHistory}
        preconnect={preconnect}
        addressTrailing={
          isWebPage && zoom !== 1 ? (
            <button
              type='button'
              onClick={() => changeZoom('reset')}
              title='Reset zoom to 100%'
              className='shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground outline-hidden transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:bg-foreground/10'
              data-track-category={TRACK}
              data-track-name='WEB_TAB_ZOOM_RESET'
            >
              {Math.round(zoom * 100)}%
            </button>
          ) : null
        }
        find={
          find.text !== null && (
            <FindBar
              text={find.text}
              result={live.find}
              onChange={find.setText}
              onStep={find.step}
              onClose={find.close}
              inputRef={find.inputRef}
              trackCategory={TRACK}
            />
          )
        }
        trailing={
          <>
            <DownloadsButton />
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <ToolbarButton label='More' trackCategory={TRACK} trackName='WEB_TAB_MENU_OPENED'>
                  <MoreHorizontal className='size-4' />
                </ToolbarButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end' className='w-60'>
                <DropdownMenuItem
                  className={MENU_ITEM}
                  disabled={!isWebPage}
                  onSelect={find.open}
                  data-track-category={TRACK}
                  data-track-name='WEB_TAB_MENU_FIND'
                >
                  <Search className={MENU_ICON} />
                  Find in page
                  <span className='ml-auto text-xs text-muted-foreground'>{MOD}F</span>
                </DropdownMenuItem>
                <div className='flex items-center gap-2.5 px-2.5 py-1 text-[13px]'>
                  <ZoomIn className={MENU_ICON} />
                  <span className={isWebPage ? 'text-foreground' : 'text-muted-foreground'}>
                    Zoom
                  </span>
                  <div className='ml-auto flex items-center gap-0.5'>
                    <ToolbarButton
                      label={`Zoom out (${MOD}-)`}
                      disabled={!isWebPage}
                      onClick={() => changeZoom('out')}
                      trackCategory={TRACK}
                      trackName='WEB_TAB_MENU_ZOOM_OUT'
                    >
                      <Minus className='size-3.5' />
                    </ToolbarButton>
                    <button
                      type='button'
                      disabled={!isWebPage}
                      onClick={() => changeZoom('reset')}
                      title='Reset to 100%'
                      className='min-w-13 rounded-md px-1 py-1 text-center text-[12px] tabular-nums text-foreground outline-hidden transition-colors hover:bg-foreground/8 focus-visible:bg-foreground/8 disabled:text-muted-foreground'
                      data-track-category={TRACK}
                      data-track-name='WEB_TAB_MENU_ZOOM_RESET'
                    >
                      {Math.round(zoom * 100)}%
                    </button>
                    <ToolbarButton
                      label={`Zoom in (${MOD}+)`}
                      disabled={!isWebPage}
                      onClick={() => changeZoom('in')}
                      trackCategory={TRACK}
                      trackName='WEB_TAB_MENU_ZOOM_IN'
                    >
                      <Plus className='size-3.5' />
                    </ToolbarButton>
                  </div>
                </div>
                <DropdownMenuItem
                  className={MENU_ITEM}
                  disabled={!isWebPage}
                  onSelect={copyLink}
                  data-track-category={TRACK}
                  data-track-name='WEB_TAB_MENU_COPY_LINK'
                >
                  <Link2 className={MENU_ICON} />
                  Copy link
                </DropdownMenuItem>
                <DropdownMenuItem
                  className={MENU_ITEM}
                  disabled={!isWebPage}
                  onSelect={() => window.electronAPI?.openExternal(url)}
                  data-track-category={TRACK}
                  data-track-name='WEB_TAB_MENU_OPEN_EXTERNAL'
                >
                  <ExternalLink className={MENU_ICON} />
                  Open in your browser
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
        pageKey={pageKey}
        trackCategory={TRACK}
      />
      <div className='min-h-0 flex-1'>
        {tab.url ? (
          <EmbeddedBrowser
            key={pageKey}
            url={tab.location ?? tab.url}
            title={hostOf(tab.location ?? tab.url)}
            shown={isActive}
            onView={view => {
              pageRef.current = asPage(view);
              syncNavigation();
            }}
            onNavigate={location => {
              setWebTabLocation(tab.id, location);
              syncNavigation();
            }}
            onLive={setLive}
            onPlaying={onPlayingChange}
          />
        ) : (
          <BrowseEmptyState />
        )}
      </div>
    </div>
  );
};

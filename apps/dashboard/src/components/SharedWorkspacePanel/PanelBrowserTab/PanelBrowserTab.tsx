import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { ExternalLink, Globe, Link2 } from 'lucide-react';
import { toast } from 'sonner';
import { BrowserToolbar, ToolbarButton, ask, IDLE_PAGE } from '../../InAppBrowser';
import type { PageLive, WebviewElement } from '../../InAppBrowser';
import { EmbeddedBrowser } from '../../workspaceItems/EmbeddedBrowser';
import { hostOf } from '../../../utils/browserAddress';
import { isElectronApp } from '../../../utils/electronApp';
import { openLink } from '../../../utils/openLink';
import type { PanelBrowserTabProps } from './PanelBrowserTab.types';

const TRACK = 'SHARED_WORKSPACE_PANEL';

export function PanelBrowserTab({
  tabId,
  url,
  shown,
  onUrlChange,
  onPlayingChange,
}: PanelBrowserTabProps): ReactElement {
  const pageRef = useRef<WebviewElement | null>(null);
  const addressRef = useRef<HTMLInputElement | null>(null);
  const [target, setTarget] = useState(url);
  const [load, setLoad] = useState(0);
  const [location, setLocation] = useState(url ?? '');
  const [live, setLive] = useState<PageLive>(IDLE_PAGE);
  const [navigation, setNavigation] = useState({ canGoBack: false, canGoForward: false });
  const isWebPage = /^https?:/.test(location);
  const embedsInFrame = !isElectronApp();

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
    if (shown && !target) requestAnimationFrame(() => addressRef.current?.focus());
  }, [shown, target]);

  const runOnPage = (action: (page: WebviewElement) => void): boolean => {
    const page = pageRef.current;
    if (!page) return false;
    ask(() => action(page), undefined);
    return true;
  };

  const go = (next: string): void => {
    const page = pageRef.current;
    if (page && target) {
      void ask(() => page.loadURL(next), Promise.resolve()).catch(() => undefined);
      return;
    }
    setTarget(next);
    setLocation(next);
    setLoad(count => count + 1);
    onUrlChange(next);
  };

  const reload = (): void => {
    if (!runOnPage(page => page.reload())) setLoad(count => count + 1);
  };

  const copyLink = (): void => {
    void navigator.clipboard
      .writeText(location)
      .then(() => toast.success('Link copied'))
      .catch(() => toast.error('Could not copy the link'));
  };

  return (
    <div data-component='PanelBrowserTab' className='flex h-full flex-col bg-background'>
      <BrowserToolbar
        url={location}
        loading={live.loading}
        canGoBack={navigation.canGoBack}
        canGoForward={navigation.canGoForward}
        onBack={() => runOnPage(page => page.goBack())}
        onForward={() => runOnPage(page => page.goForward())}
        onReload={reload}
        onStop={() => runOnPage(page => page.stop())}
        onGo={go}
        addressRef={addressRef}
        pageKey={`${tabId}:${load}`}
        trackCategory={TRACK}
        trailing={
          <>
            <ToolbarButton
              label='Copy link'
              onClick={copyLink}
              disabled={!isWebPage}
              trackCategory={TRACK}
              trackName='BROWSER_COPY_LINK'
            >
              <Link2 className='size-4' />
            </ToolbarButton>
            <ToolbarButton
              label='Open in your browser'
              onClick={() => openLink(location, null, { force: 'external' })}
              disabled={!isWebPage}
              trackCategory={TRACK}
              trackName='BROWSER_OPEN_EXTERNAL'
            >
              <ExternalLink className='size-4' />
            </ToolbarButton>
          </>
        }
      />
      {embedsInFrame && target ? (
        <div className='flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-muted-foreground'>
          <span className='min-w-0 flex-1 truncate'>
            {"Some sites can't be shown inside the app."}
          </span>
          <button
            type='button'
            onClick={() => openLink(location, null, { force: 'external' })}
            className='shrink-0 font-medium text-foreground hover:underline'
            data-track-category={TRACK}
            data-track-name='BROWSER_FRAME_OPEN_EXTERNAL'
          >
            Open in a new tab
          </button>
        </div>
      ) : null}
      <div className='min-h-0 flex-1'>
        {target ? (
          <EmbeddedBrowser
            key={`${tabId}:${load}`}
            url={target}
            title={hostOf(target)}
            shown={shown}
            onView={view => {
              pageRef.current = view as unknown as WebviewElement | null;
              syncNavigation();
            }}
            onNavigate={next => {
              setLocation(next);
              onUrlChange(next);
              syncNavigation();
            }}
            onLive={setLive}
            onPlaying={onPlayingChange}
          />
        ) : (
          <div className='flex h-full flex-col items-center justify-center gap-3 px-8 text-center'>
            <Globe className='size-9 text-muted-foreground' strokeWidth={1.5} aria-hidden='true' />
            <p className='text-sm font-medium text-foreground'>Browse the web</p>
            <p className='max-w-xs text-sm text-muted-foreground'>
              Type a URL or a search in the address bar above.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

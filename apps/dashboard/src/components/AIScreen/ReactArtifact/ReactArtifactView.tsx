import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type ReactElement,
} from 'react';
import {
  Check,
  Code2,
  Settings2,
  Loader2,
  Maximize2,
  Pencil,
  Play,
  RefreshCw,
  Save,
  Sparkles,
  X,
} from 'lucide-react';

import { SandpackProvider, SandpackLayout, SandpackPreview } from '@codesandbox/sandpack-react';
import {
  loadArtifactPayload,
  loadSavedArtifactPayload,
  sandpackThemeName,
  toSandpackFiles,
  withImplicitPeerDeps,
  SANDPACK_ENTRY,
} from './ReactArtifact.utils';
import type { ReactArtifactPayload, ReactArtifactViewProps } from './ReactArtifact.types';
import { ArtifactCodeView } from './ArtifactCodeView';
import { useArtifactDataBridge, type PreviewClientRef } from './useArtifactDataBridge';
import { useArtifactAgentBridge, type ArtifactApprovalNeed } from './useArtifactAgentBridge';
import { ArtifactApproval } from './ArtifactApproval';
import { useArtifactDirectoryBridge } from './useArtifactDirectoryBridge';
import { useArtifactRequestBridge } from './useArtifactRequestBridge';
import { useArtifactContextBridge } from './useArtifactContextBridge';
import { useArtifactSurfaceBridge } from './useArtifactSurfaceBridge';
import { ArtifactSurfaceHealth, type ArtifactSurfaceHealthState } from './ArtifactSurfaceHealth';
import type { XyneAppContext } from './artifactData.constants';
import type { ActionGateRef } from './artifactActionGate';
import { useColorScheme, useDocumentVisible } from '../../ArtifactSurfaces/environment';
import { ArtifactSavedIndicator } from './ArtifactSavedIndicator';
import { ArtifactBootOverlay } from './ArtifactBootOverlay';
import { ArtifactErrorOverlay } from './ArtifactErrorOverlay';
import { AppLoaderMark } from '../../AppLoader/AppLoaderMark';
import { useAuthContextValues } from '../../../hooks/useAuth';
import { UnmountWhenCovered } from '../../../hooks/usePageCoverage';
import { TOP_BAR_HEIGHT_CLASS } from '../../AppNavigator/topBarHeight';
import { declaredSurfaces } from '../../ArtifactApp/appSurfaces';
// Forces Sandpack's own auto-height wrapper elements to fill the frame; see the
// file header for why `--sp-layout-height` alone is not enough.
import './sandpackOverrides.css';

/**
 * Same rules as sandpackOverrides.css, embedded so they arrive with the
 * component even when the standalone stylesheet doesn't (stale HMR graph,
 * service-worker-cached CSS chunk). The selectors are idempotent, so applying
 * both is harmless. Verified in a headless-Chrome repro of this exact DOM:
 * with these rules every sp-* layer fills the host; without them the chain
 * collapses to the iframe's bundler-reported content height.
 */
export const SANDPACK_FILL_CSS = `
.xyne-artifact-sandpack { position: relative; }
.xyne-artifact-sandpack .sp-wrapper { position: absolute; inset: 0; }
.xyne-artifact-sandpack .sp-layout,
.xyne-artifact-sandpack .sp-stack,
.xyne-artifact-sandpack .sp-preview-container { height: 100%; min-height: 0; }
.xyne-artifact-sandpack .sp-layout { border: none; border-radius: 0; }
.xyne-artifact-sandpack .sp-overlay.sp-loading { display: none; }
.xyne-artifact-sandpack .sp-preview-iframe {
  height: 100% !important;
  min-height: 0 !important;
  max-height: none !important;
  flex: 1;
}
`;

/**
 * Overlay and widget frames. An overlay must let Spaces show through, so every
 * layer Sandpack paints is cleared and the iframe keeps a `normal` colour
 * scheme (a mismatched scheme makes the browser fill the frame). Neither
 * surface shows Sandpack's preview buttons.
 */
const SANDPACK_SURFACE_CSS = `
/* The shell reports failures itself (ArtifactSurfaceHealth); Sandpack's own
   error and restart covers must never sit over the window or a widget. */
.xyne-artifact-surface .sp-preview-actions,
.xyne-artifact-surface .sp-overlay { display: none; }
.xyne-artifact-surface-overlay .sp-wrapper,
.xyne-artifact-surface-overlay .sp-preview,
.xyne-artifact-surface-overlay .sp-layout,
.xyne-artifact-surface-overlay .sp-stack,
.xyne-artifact-surface-overlay .sp-preview-container,
.xyne-artifact-surface-overlay .sp-preview-iframe {
  background: transparent !important;
  color-scheme: normal;
}
`;

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; payload: ReactArtifactPayload };

/** Inline height, chosen to match how a long code block sits in the thread:
 *  tall enough for a real UI, short enough that the reply stays scannable. */
const INLINE_HEIGHT = 420;

/**
 * The running project, isolated from the thread's render cycle.
 *
 * Sandpack's `useFiles` compares `files` / `customSetup` by REFERENCE and calls
 * `setState(getSandpackStateFromProps(props))` whenever either changes, which
 * re-registers the bundler. Building those objects inline in the parent would
 * hand it a fresh reference on every render — and the thread re-renders on
 * scroll — so the preview would restart continuously. Memoizing on `payload`
 * (stable once loaded) is what keeps the sandbox alive.
 */
const ArtifactSandpack = memo(
  ({
    payload,
    theme,
    refreshRef,
    canWrite,
    canInvokeAgents,
    currentUserId,
    appId,
    attachmentId,
    fill,
    contextRef,
    pushContextRef,
    surfaceMode,
    healthRef,
    isOverlayApp,
    actionGateRef,
  }: {
    payload: ReactArtifactPayload;
    theme: 'light' | 'dark';
    canWrite: boolean;
    canInvokeAgents: boolean;
    /** Resolves DM names and excludes the viewer from participant lists. */
    currentUserId: string;
    appId?: string;
    /** Identifies an artifact that has not been saved yet, so it can still run
     *  agents from the chat thread it was generated in. */
    attachmentId?: string;
    /** Stable ref object — passing a changing prop here would remount the sandbox. */
    refreshRef: MutableRefObject<(() => Promise<void>) | null>;
    /** Also refs, for the same reason: the context changes (a channel switch)
     *  must reach a RUNNING app as a message, not as a new prop that reboots it. */
    contextRef: MutableRefObject<XyneAppContext | null>;
    pushContextRef: MutableRefObject<(() => void) | null>;
    /** Drives the boot overlay's scale and surface. A plain boolean, so the
     *  memo's shallow compare still holds and the iframe is never torn down. */
    fill: boolean;
    /** Set when running as an overlay or widget: health is reported instead
     *  of drawing the boot and error covers. */
    surfaceMode?: 'overlay' | 'widget';
    /** Stable ref, for the same reason as `contextRef`. */
    healthRef: MutableRefObject<((state: ArtifactSurfaceHealthState) => void) | null>;
    /** The build declares `overlay`: only such an app may ask to be previewed
     *  as the overlay. A plain boolean, so the memo still holds. */
    isOverlayApp: boolean;
    actionGateRef?: ActionGateRef;
  }): ReactElement => {
    const previewRef = useRef<PreviewClientRef | null>(null);
    const approvalRef = useRef<((need: ArtifactApprovalNeed | null) => void) | null>(null);

    // Lives inside the memoized child so there is exactly one bridge per
    // sandbox, paired with its own iframe — true for the inline card, the
    // dialog and the saved-app screen alike.
    useArtifactDataBridge({
      requirements: payload.dataRequirements,
      canWrite,
      ...(appId ? { appId } : {}),
      previewRef,
      refreshRef,
      ...(actionGateRef ? { actionGateRef } : {}),
    });

    // Separate from the data bridge: agent runs outlive the app and must not be
    // torn down with it, and an agent-only app declares no data requirements.
    useArtifactAgentBridge({
      canInvokeAgents,
      ...(appId ? { appId } : {}),
      ...(attachmentId ? { attachmentId } : {}),
      previewRef,
      approvalRef,
      ...(actionGateRef ? { actionGateRef } : {}),
    });

    // Ids are opaque and two of the naming rules are not guessable, so the host
    // resolves them with the app's own helpers rather than letting generated
    // code join a user table and get it wrong.
    useArtifactDirectoryBridge({ currentUserId, previewRef });

    // Runs the app's backend SDK / storage fetches as the current viewer: the
    // app tunnels them here (it has no cookie), the host performs the real
    // same-origin fetch, allow-listed to /api/sdk/v3.
    useArtifactRequestBridge({
      previewRef,
      ...(appId ? { appId } : {}),
      ...(actionGateRef ? { actionGateRef } : {}),
    });

    // Where the app is open. Answered on request and pushed on change, so an app
    // that stays alive across a channel switch follows the user.
    useArtifactContextBridge({ previewRef, contextRef, pushRef: pushContextRef });

    // Widget size, navigation, the app's own overlay, the pointer for an
    // overlay, and messages between running copies of the same app.
    useArtifactSurfaceBridge({
      previewRef,
      contextRef,
      isOverlayApp,
      ...(appId ? { appId } : {}),
      ...(actionGateRef ? { actionGateRef } : {}),
    });

    const files = useMemo(() => toSandpackFiles(payload), [payload]);
    const customSetup = useMemo(
      () => ({
        dependencies: withImplicitPeerDeps(payload.dependencies),
        // NOT payload.entry — that names the root *component* file, which
        // exports a component but never mounts it. Booting the bundler from it
        // produces a clean build and a blank page.
        entry: SANDPACK_ENTRY,
      }),
      [payload],
    );

    return (
      <SandpackProvider template='react-ts' theme={theme} files={files} customSetup={customSetup}>
        <SandpackLayout>
          {/* Sandpack's error overlay is replaced by ArtifactErrorOverlay below,
              which shows the same failure with a way to act on it. */}
          <SandpackPreview
            ref={previewRef}
            showOpenInCodeSandbox={false}
            showSandpackErrorOverlay={false}
          />
        </SandpackLayout>
        {/* An overlay takes no clicks, so it has no approval step: its app is told instead. */}
        {surfaceMode !== 'overlay' && <ArtifactApproval approvalRef={approvalRef} />}
        {surfaceMode ? (
          <>
            {/* A widget still shows the mark while it boots; an overlay never covers the window. */}
            {surfaceMode === 'widget' && <ArtifactBootOverlay fill={false} />}
            <ArtifactSurfaceHealth previewRef={previewRef} healthRef={healthRef} />
          </>
        ) : (
          <>
            <ArtifactBootOverlay fill={fill} />
            <ArtifactErrorOverlay fill={fill} previewRef={previewRef} />
          </>
        )}
      </SandpackProvider>
    );
  },
);
ArtifactSandpack.displayName = 'ArtifactSandpack';

/**
 * The generated project, running. Rendered inline in the thread by default and
 * with `fill` inside the side panel — the same Sandpack either way, only the
 * sizing differs.
 *
 * Sandpack does not bundle in-page — the preview is an iframe whose document is
 * served by the CodeSandbox bundler, so it needs `frame-src`/`connect-src` to
 * allow that origin. The Electron shell injects its own CSP
 * (apps/electron/src/services/request-interceptor.ts) and must list it too.
 */
const TAB_LABELS = { preview: 'Preview', code: 'Code', settings: 'Settings' } as const;

export const ReactArtifactView = ({
  artifact,
  hostContext,
  fill = false,
  onExpand,
  expandLabel = 'Open full screen',
  onClose,
  titleSlot,
  hideTitle = false,
  settingsSlot,
  headerActions,
  onSave,
  saveState = 'idle',
  surfaceMode,
  onSurfaceHealth,
  actionGateRef,
}: ReactArtifactViewProps): ReactElement => {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [tab, setTab] = useState<'preview' | 'code' | 'settings'>('preview');
  const [refreshingData, setRefreshingData] = useState(false);
  const refreshRef = useRef<(() => Promise<void>) | null>(null);

  // The context an app may ask for. Callers rebuild the object every render, so
  // it is compared by VALUE here and only the refs cross into the memoized
  // sandbox — a changing prop there would tear the iframe down.
  // Whether the page is on screen and its light/dark scheme are the host's to
  // know, so they join every context here rather than at each caller.
  const visible = useDocumentVisible();
  const colorScheme = useColorScheme();
  const resolvedContext = useMemo(
    (): XyneAppContext => ({
      ...(hostContext ?? { v: 1, surface: 'chat', layout: 'fullscreen' }),
      visible,
      colorScheme,
    }),
    [hostContext, visible, colorScheme],
  );
  const contextKey = useMemo(() => JSON.stringify(resolvedContext), [resolvedContext]);
  const contextRef = useRef<XyneAppContext | null>(resolvedContext);
  const pushContextRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    contextRef.current = resolvedContext;
    pushContextRef.current?.();
    // `contextKey` rather than the object: same content must not re-push.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextKey]);
  // Read through a ref so the memoized sandbox never sees a changing prop.
  const healthRef = useRef<((state: ArtifactSurfaceHealthState) => void) | null>(null);
  const isOverlayApp = declaredSurfaces(artifact.manifest).includes('overlay');
  useEffect(() => {
    healthRef.current = onSurfaceHealth ?? null;
  }, [onSurfaceHealth]);
  const auth = useAuthContextValues();
  const theme = useMemo(() => sandpackThemeName(), []);
  const { attachmentId, inlineData, savedAppId, versionId } = artifact;

  // Keyed on the ids, NOT on `artifact`: callers rebuild that object each
  // render, and depending on its identity would re-enter `loading` — tearing
  // down the whole Sandpack subtree — every time the thread re-rendered.
  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });

    // Inline bytes win when present: the artifact was just generated in this
    // session, so they are already here and exactly what this turn produced —
    // fetching would be a needless round trip against a row written moments ago.
    // Otherwise address the app by id, the only route that works for someone who
    // was never in the originating chat, pinned to THIS turn's version so a card
    // keeps rendering what its message described even after later generations
    // move the app on.
    const load = inlineData
      ? loadArtifactPayload({ attachmentId, inlineData })
      : savedAppId
        ? loadSavedArtifactPayload(savedAppId, versionId)
        : loadArtifactPayload({ attachmentId });

    load
      .then(payload => {
        if (!cancelled) setState({ status: 'ready', payload });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState({
          status: 'error',
          message: err instanceof Error ? err.message : 'Failed to load this artifact.',
        });
        healthRef.current?.('failed');
      });

    return (): void => {
      cancelled = true;
    };
  }, [attachmentId, inlineData, savedAppId, versionId]);

  const shellClass = fill
    ? 'flex h-full min-h-0 flex-1 flex-col'
    : 'my-3 flex flex-col overflow-hidden rounded-lg border border-border bg-card';
  const bodyStyle: CSSProperties = fill ? { flex: 1, minHeight: 0 } : { height: INLINE_HEIGHT };

  if (surfaceMode) {
    if (state.status !== 'ready') {
      // An overlay draws nothing until it runs; a widget shows the mark.
      return surfaceMode === 'overlay' ? (
        <div className='h-full w-full' />
      ) : (
        <div
          className='flex h-full w-full items-center justify-center'
          role='status'
          aria-label='Loading app'
        >
          <AppLoaderMark size='sm' />
        </div>
      );
    }
    return (
      <div
        className={`xyne-artifact-sandpack xyne-artifact-surface xyne-artifact-surface-${surfaceMode} h-full w-full`}
        style={{ ['--sp-layout-height' as string]: '100%' } as CSSProperties}
        data-testid={`react-artifact-${surfaceMode}`}
      >
        <style>{SANDPACK_FILL_CSS}</style>
        <style>{SANDPACK_SURFACE_CSS}</style>
        <ArtifactSandpack
          payload={state.payload}
          theme={theme}
          refreshRef={refreshRef}
          contextRef={contextRef}
          pushContextRef={pushContextRef}
          fill
          canWrite
          canInvokeAgents
          currentUserId={auth.userID ?? ''}
          surfaceMode={surfaceMode}
          healthRef={healthRef}
          isOverlayApp={isOverlayApp}
          {...(actionGateRef ? { actionGateRef } : {})}
          {...(artifact.savedAppId ? { appId: artifact.savedAppId } : {})}
        />
      </div>
    );
  }

  if (state.status !== 'ready') {
    return (
      <div className={shellClass}>
        <div
          className='flex flex-col items-center justify-center gap-2 p-6 text-center'
          style={bodyStyle}
        >
          {state.status === 'loading' ? (
            // Same mark the sandbox overlay uses, so fetching the payload and
            // booting the bundler read as one wait instead of two loaders
            // swapping places.
            <div role='status' aria-label='Loading app'>
              <AppLoaderMark size={fill ? 'md' : 'sm'} />
            </div>
          ) : (
            <>
              <p className='text-sm font-medium text-foreground'>Could not open this app</p>
              <p className='text-xs text-muted-foreground'>{state.message}</p>
            </>
          )}
        </div>
      </div>
    );
  }

  const { payload } = state;

  return (
    <div className={shellClass} data-testid='react-artifact'>
      <div
        className={`@container/arthead flex min-w-0 items-center justify-between gap-2 border-b px-3 ${
          // Only when filling a panel does this sit on the same row as the
          // AppNavigator, so it has to match both its height and its seam
          // colour. Inline in a transcript it is a card header, not a top bar:
          // content-sized, with the ordinary card border.
          fill
            ? // Filling a panel, this sits on the same row as the chat's own
              // top bar, which reads white because it is transparent over a
              // `bg-background` panel. The pane's shell has no background of
              // its own, so state it here or the window grey shows through and
              // the two headers do not match across the split.
              `${TOP_BAR_HEIGHT_CLASS} border-sidebar-border-muted bg-background`
            : 'border-border py-2'
        }`}
      >
        {titleSlot ??
          (hideTitle ? (
            // Keeps `justify-between` pushing the actions right now that the
            // title is gone; without a left child they would centre themselves.
            <span aria-hidden='true' />
          ) : (
            <span
              className='min-w-0 truncate text-sm font-medium text-foreground'
              title={payload.title}
            >
              {payload.title}
            </span>
          ))}

        {/* One group, so the bar reads as title | actions. Without it,
            justify-between spreads every control evenly across the header. */}
        <div className='flex shrink-0 items-center gap-1'>
          {fill && (
            <div className='flex shrink-0 items-center gap-0.5 rounded-md bg-muted p-0.5'>
              {/* eslint-disable-next-line @typescript-eslint/naming-convention -- JSX component refs must be PascalCase */}
              {(
                [
                  ['preview', Play],
                  ['code', Code2],
                  // Only when a caller supplied settings — the inline card and
                  // the dialog have no app behind them to configure.
                  ...(settingsSlot ? ([['settings', Settings2]] as const) : []),
                ] as const
              ).map(([value, Icon]) => (
                <button
                  key={value}
                  type='button'
                  onClick={() => setTab(value)}
                  aria-label={TAB_LABELS[value]}
                  title={TAB_LABELS[value]}
                  className={`flex min-h-6 items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors @max-xl/arthead:px-1.5 ${
                    tab === value
                      ? 'bg-card text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                  data-track-category='AskAI'
                  data-track-name='ReactArtifactTab'
                  data-track-metadata={JSON.stringify({ tab: value })}
                >
                  <Icon className='h-3.5 w-3.5' aria-hidden='true' />
                  <span className='@max-xl/arthead:hidden'>{TAB_LABELS[value]}</span>
                </button>
              ))}
            </div>
          )}
          {payload.invokesAgents && (
            <span
              className='flex shrink-0 items-center gap-1 rounded-full bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-600 dark:text-violet-400'
              title='This app can run an AI agent as you. Runs continue if you close the app.'
              aria-label='Uses AI agents'
            >
              <Sparkles className='h-3 w-3' aria-hidden='true' />
              <span className='@max-xl/arthead:hidden'>Uses AI agents</span>
            </span>
          )}
          {payload.writes && (
            <span
              className='flex shrink-0 items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400'
              title='This app can change data in your workspace. Changes are immediate and cannot be undone.'
              aria-label='Can make changes'
            >
              <Pencil className='h-3 w-3' aria-hidden='true' />
              <span className='@max-xl/arthead:hidden'>Can make changes</span>
            </span>
          )}
          {savedAppId && (
            <span className='flex shrink-0 @max-sm/arthead:hidden'>
              <ArtifactSavedIndicator appId={savedAppId} {...(versionId ? { versionId } : {})} />
            </span>
          )}
          {payload.dataRequirements?.some(r => r.source) && (
            <button
              data-ph-capture-attribute-track-id='react_artifact_refresh_data'
              type='button'
              onClick={() => {
                setRefreshingData(true);
                void refreshRef.current?.().finally(() => setRefreshingData(false));
              }}
              disabled={refreshingData}
              className='shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-60'
              aria-label='Refresh data'
              title='Refresh data'
              data-track-category='AskAI'
              data-track-name='ReactArtifactRefreshData'
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshingData ? 'animate-spin' : ''}`}
                aria-hidden='true'
              />
            </button>
          )}
          {onSave && (
            <button
              data-ph-capture-attribute-track-id='react_artifact_save'
              type='button'
              onClick={() => onSave(artifact)}
              disabled={saveState !== 'idle'}
              className='shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-60'
              aria-label={saveState === 'saved' ? 'Saved' : 'Save app'}
              title={saveState === 'saved' ? 'Saved to your apps' : 'Save app'}
              data-track-category='AskAI'
              data-track-name='ReactArtifactSave'
            >
              {saveState === 'saving' ? (
                <Loader2 className='h-3.5 w-3.5 animate-spin' aria-hidden='true' />
              ) : saveState === 'saved' ? (
                <Check className='h-3.5 w-3.5 text-emerald-500' aria-hidden='true' />
              ) : (
                <Save className='h-3.5 w-3.5' aria-hidden='true' />
              )}
            </button>
          )}
          {headerActions}
          {onExpand && (
            <button
              type='button'
              onClick={() => onExpand(artifact)}
              className='shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
              aria-label={expandLabel}
              title={expandLabel}
              data-track-category='AskAI'
              data-track-name='ReactArtifactExpand'
            >
              <Maximize2 className='h-3.5 w-3.5' aria-hidden='true' />
            </button>
          )}
          {onClose && (
            <button
              type='button'
              onClick={onClose}
              className='shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
              aria-label='Close'
              data-track-category='AskAI'
              data-track-name='ReactArtifactClose'
            >
              <X className='h-4 w-4' aria-hidden='true' />
            </button>
          )}
        </div>
      </div>

      {/* `--sp-layout-height` is the height Sandpack gives `.sp-stack` (default
          300px). It only resolves to something useful once its auto-height
          ancestors are made definite — that is what sandpackOverrides.css does. */}
      <div
        className='xyne-artifact-sandpack'
        style={
          {
            ...bodyStyle,
            ['--sp-layout-height' as string]: '100%',
            display: tab === 'preview' ? undefined : 'none',
          } as CSSProperties
        }
      >
        <style>{SANDPACK_FILL_CSS}</style>
        {/* Not under full-page search: the app stops there, as leaving the page stopped it, and
            starts again on return. Agent runs it already started keep going, as they did then. */}
        <UnmountWhenCovered fallback={<div className='h-full w-full bg-background' />}>
          <ArtifactSandpack
            payload={payload}
            theme={theme}
            refreshRef={refreshRef}
            contextRef={contextRef}
            pushContextRef={pushContextRef}
            fill={fill}
            healthRef={healthRef}
            isOverlayApp={isOverlayApp}
            {...(actionGateRef ? { actionGateRef } : {})}
            canWrite
            canInvokeAgents
            currentUserId={auth.userID ?? ''}
            {...(artifact.savedAppId ? { appId: artifact.savedAppId } : {})}
            {...(!artifact.savedAppId && attachmentId ? { attachmentId } : {})}
          />
        </UnmountWhenCovered>
      </div>
      {fill && tab === 'code' && (
        <div style={bodyStyle}>
          <ArtifactCodeView payload={payload} />
        </div>
      )}
      {fill && tab === 'settings' && settingsSlot && (
        // Explicit background: Preview paints its own (the Sandpack iframe) and
        // Code paints its own (the editor), so the pane shell deliberately has
        // none. A plain panel has to supply it or the app behind shows through.
        <div style={bodyStyle} className='overflow-y-auto bg-background'>
          {settingsSlot}
        </div>
      )}
    </div>
  );
};

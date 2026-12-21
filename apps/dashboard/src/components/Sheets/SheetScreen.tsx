import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { useOutletContext, useParams } from 'react-router-dom';
import { CanvasRole } from '@xyne/shared';
import type { CalcEngine } from '@xyne-sheets/core';
import { Engine } from '@xyne-sheets/engine';
import { instantiateWasmEngine, wasmUrl } from '@xyne-sheets/engine-wasm';
import {
  Presence,
  Spreadsheet,
  createWorkbook,
  initBlank,
  standardFeatures,
} from '@xyne-sheets/sheets';
import { useAuth } from '../../hooks/useAuth';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { useSheetYjsProvider } from '../../hooks/useSheetYjsProvider';
import { useZero } from '../../hooks/useZero';
import { mutators } from '../../zero/mutators';
import { queries } from '../../zero/queries';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { DelayedSpinner } from '../ui/DelayedSpinner';
import { DocumentNotFoundIcon } from '../icons';
import { useNavigate } from '../../hooks/useWorkspaceNavigate';
import { CanvasShareModal } from '../Canvas/CanvasShareModal';
import type { Canvas, CanvasParticipant } from '../Canvas/Canvas.types';
import type { CanvasPanelOutletContext } from '../Canvas/CanvasPanel/CanvasPanel';
import { sheetChrome } from './SheetChrome';
import { useSheetTheme } from './useSheetTheme';
import './sheets.css';

type EngineFactory = () => CalcEngine;
let engineFactory: Promise<EngineFactory> | undefined;

// The TypeScript engine is the fallback when the wasm module cannot load.
const loadEngineFactory = (): Promise<EngineFactory> =>
  // A same-origin static asset: streaming compilation needs the fetch Response.
  // eslint-disable-next-line local-rules/no-fetch-use-axios
  (engineFactory ??= instantiateWasmEngine(fetch(wasmUrl)).then(
    make => make,
    () => () => new Engine(),
  ));

const features = standardFeatures();

const SheetScreen = (): ReactElement => {
  const { sheetId = '' } = useParams<{ sheetId: string }>();
  // One provider, doc and workbook per sheet.
  return <SheetEditor key={sheetId} sheetId={sheetId} />;
};

const SheetEditor = ({ sheetId }: { sheetId: string }): ReactElement => {
  const panel = useOutletContext<CanvasPanelOutletContext | null>();
  const { user } = useAuth();
  const z = useZero();
  const userId = user?.id ?? '';
  const userName = user?.name || user?.email?.split('@')[0] || 'Anonymous';

  const navigate = useNavigate();
  const theme = useSheetTheme();
  const [row, details] = useCachedQuery(queries.getCanvas({ canvasId: sheetId }), {
    enabled: !!sheetId,
  });
  const sheet = row as (Canvas & { participants?: CanvasParticipant[] }) | undefined;

  const {
    doc,
    awareness,
    provider,
    connectionStatus,
    isReadOnly,
    connectionFailed,
    isReconnecting,
    reconnect,
    collaborators,
  } = useSheetYjsProvider({ sheetId, userId, userName });

  // Built after the first sync, so a new sheet gets its blank tab once and an old one none.
  const [synced, setSynced] = useState(false);
  useEffect(() => {
    if (!provider || synced) return;
    if (provider.synced) {
      setSynced(true);
      return;
    }
    const onSynced = (): void => setSynced(true);
    provider.on('synced', onSynced);
    return (): void => provider.off('synced', onSynced);
  }, [provider, connectionStatus, synced]);

  const [makeEngine, setMakeEngine] = useState<EngineFactory | null>(null);
  useEffect(() => {
    void loadEngineFactory().then(make => setMakeEngine(() => make));
  }, []);

  const opened = useMemo(() => {
    if (!synced || !makeEngine) return null;
    const engine = makeEngine();
    return { engine, workbook: createWorkbook(doc, { engine }) };
  }, [synced, makeEngine, doc]);
  const workbook = opened?.workbook ?? null;
  useEffect(
    () => (): void => {
      opened?.workbook.destroy();
      // The wasm engine holds memory inside the shared instance.
      (opened?.engine as { dispose?: () => void } | undefined)?.dispose?.();
    },
    [opened],
  );
  useEffect(() => {
    if (workbook && !isReadOnly) initBlank(workbook);
  }, [workbook, isReadOnly]);

  // Presence publishes selections. The provider hook already publishes `user`.
  const presence = useMemo(
    () => (workbook && awareness ? new Presence(workbook, awareness) : undefined),
    [workbook, awareness],
  );

  const [showShare, setShowShare] = useState(false);

  if (!workbook) {
    if (!connectionFailed && (details.type !== 'complete' || sheet))
      return <DelayedSpinner className='h-full bg-background' label='Opening sheet' />;
    // The row is visible, so the failure is the connection, not access.
    if (sheet)
      return (
        <div className='flex h-full w-full flex-col items-center justify-center gap-4 bg-muted text-center'>
          <p className='text-muted-foreground'>Could not open the sheet.</p>
          <Button
            variant='secondary'
            onClick={reconnect}
            data-track-category='SHEET'
            data-track-name='Reconnect_Sheet_Open'
          >
            Reconnect
          </Button>
        </div>
      );
    return (
      <div className='flex h-full w-full items-center justify-center bg-muted'>
        <div className='mx-auto flex max-w-md flex-col items-center text-center'>
          <div className='text-muted-foreground'>
            <DocumentNotFoundIcon color='currentColor' size={64} />
          </div>
          <h3 className='mb-2 text-xl font-semibold text-foreground'>Sheet not found</h3>
          <p className='mb-6 text-muted-foreground'>
            This sheet does not exist, or you do not have permission to view it.
          </p>
          <Button
            variant='secondary'
            onClick={() => void navigate(-1)}
            data-track-category='SHEET'
            data-track-name='Go_Back_Not_Found'
          >
            <ArrowLeft size={16} />
            Back
          </Button>
        </div>
      </div>
    );
  }

  const title = sheet?.title || 'Untitled Sheet';
  const status = (connectionFailed || isReconnecting) && (
    <div
      className='flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1 text-xs text-destructive shadow-xs'
      title={
        isReconnecting
          ? 'Reconnecting to the sheet...'
          : 'Connection to the sheet failed. Your changes may not be saved.'
      }
    >
      <span className='max-w-[220px] truncate'>
        {isReconnecting ? 'Reconnecting…' : 'Connection failed'}
      </span>
      <Button
        size='sm'
        variant='outline'
        onClick={reconnect}
        disabled={isReconnecting}
        className='h-6 shrink-0 px-2 py-0 text-xs'
        data-track-category='SHEET'
        data-track-name='Reconnect_Sheet'
      >
        {isReconnecting ? (
          <span className='flex items-center gap-1'>
            <Loader2 size={12} className='animate-spin' />
            Reconnecting
          </span>
        ) : (
          'Reconnect'
        )}
      </Button>
    </div>
  );
  const people = [
    { id: userId, name: userName },
    ...collaborators.filter(c => c.id !== userId).map(c => ({ id: c.id, name: c.name })),
  ];

  return (
    <div className='sheet-editor flex h-full flex-col bg-background'>
      <Spreadsheet
        workbook={workbook}
        {...(presence ? { presence } : {})}
        title={title}
        features={features}
        user={{ id: userId, name: userName }}
        readOnly={isReadOnly}
        theme={theme}
        chrome={shell =>
          sheetChrome(shell, {
            leftSlot: panel?.leftHeaderSlot,
            title,
            onRename: next =>
              z.mutate(mutators.canvas.update({ id: sheetId, title: next, timestamp: Date.now() })),
            readOnly: isReadOnly,
            people,
            onShare: sheet ? () => setShowShare(true) : null,
            status,
          })
        }
      />
      {showShare && sheet && (
        <Dialog open onOpenChange={open => !open && setShowShare(false)} title='Share Sheet'>
          <CanvasShareModal
            key={sheet.id}
            onClose={() => setShowShare(false)}
            canvas={sheet}
            isOwner={sheet.createdBy === userId || sheet.accessLevel === CanvasRole.OWNER}
            isEditor={sheet.accessLevel === CanvasRole.EDITOR}
            participants={sheet.participants}
            {...(sheet.channelId ? { channelId: sheet.channelId } : {})}
          />
        </Dialog>
      )}
    </div>
  );
};

export default SheetScreen;

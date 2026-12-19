import { Suspense, type ReactElement } from 'react';
import { ChartColumn, Code, GitCompare, SquarePen, Table, Workflow } from 'lucide-react';
import { InsideWidgetPreviewContext } from '../../flowUI/nodes/WidgetPreview';
import CanvasScreen from '../../Canvas/CanvasScreen';
import { DelayedSpinner } from '../../ui/DelayedSpinner';
import {
  canvasIdOfCard,
  getPanelCard,
  type PanelCardKind,
  type PanelCardRef,
} from '../../../utils/threadPanelCards';

export function panelCardIcon(kind: PanelCardKind, className: string): ReactElement {
  switch (kind) {
    case 'code':
      return <Code className={className} aria-hidden='true' />;
    case 'diff':
      return <GitCompare className={className} aria-hidden='true' />;
    case 'table':
      return <Table className={className} aria-hidden='true' />;
    case 'chart':
      return <ChartColumn className={className} aria-hidden='true' />;
    case 'diagram':
      return <Workflow className={className} aria-hidden='true' />;
    case 'canvas':
      return <SquarePen className={className} aria-hidden='true' />;
  }
}

interface PanelCardTabProps {
  card: PanelCardRef;
}

export function PanelCardTab({ card: ref }: PanelCardTabProps): ReactElement {
  const canvasId = canvasIdOfCard(ref);
  if (canvasId) {
    return (
      <Suspense fallback={<DelayedSpinner className='m-auto' />}>
        <div className='h-full min-h-0'>
          <CanvasScreen canvasId={canvasId} />
        </div>
      </Suspense>
    );
  }
  const card = getPanelCard(ref.key);
  if (!card) {
    return (
      <div className='flex h-full items-center justify-center p-6 text-center'>
        <p className='text-sm text-muted-foreground'>
          This card isn&apos;t open anymore. Open it again from the chat.
        </p>
      </div>
    );
  }
  return (
    <InsideWidgetPreviewContext.Provider value={true}>
      <div className='h-full overflow-y-auto px-6 py-5'>
        <div className='mx-auto flex max-w-3xl flex-col gap-5'>{card.render()}</div>
      </div>
    </InsideWidgetPreviewContext.Provider>
  );
}

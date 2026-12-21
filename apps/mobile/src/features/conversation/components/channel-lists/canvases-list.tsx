import { useRouter } from 'expo-router';
import { NotebookText } from 'lucide-react-native';
import { useMemo, type ReactElement } from 'react';
import { CanvasVisibility, type Canvas, type CanvasParticipant } from '@xyne/shared';

import { useQuery } from '@/src/hooks/useQuery';
import { queries } from '@/src/zero/queries';

import { LIST_LINE_TEXT_INSET, ListLine, ListLineDetail } from './list-line';
import { ListEmpty } from './list-empty';
import { LetterTile } from './letter-tile';
import { groupByMonth, MonthSections } from './month-sections';
import type { ListPageProps } from './use-page-limit';
import { CanvasGlyph } from '@/src/ui/icons';

type CanvasRow = Canvas & { participants?: readonly CanvasParticipant[] };

/** As many as the canvases screen loads. */
const CANVAS_LIMIT = 25;

function updatedAgo(timestamp?: number | null): string {
  if (!timestamp) return '';
  const minutes = Math.floor((Date.now() - timestamp) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

/** The conversation's canvases, newest first, in cards by the month each was last edited. */
export function CanvasesList({ channelId }: ListPageProps): ReactElement {
  const router = useRouter();
  const [canvases] = useQuery(
    queries.channelCanvasesPaginated({
      channelId,
      includeQuartoDocs: false,
      limit: CANVAS_LIMIT,
      start: null,
    }),
    { enabled: !!channelId },
  );
  const items = useMemo(
    (): CanvasRow[] =>
      (Array.isArray(canvases) ? [...(canvases as CanvasRow[])] : []).sort(
        (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
      ),
    [canvases],
  );
  // By the month each was last edited in.
  const sections = useMemo(() => groupByMonth(items, canvas => canvas.updatedAt ?? 0), [items]);

  if (items.length === 0) {
    return (
      <ListEmpty
        icon={CanvasGlyph}
        title='No canvases yet'
        body='Canvases shared in this conversation will appear here.'
      />
    );
  }

  return (
    <MonthSections
      sections={sections}
      dividerInset={LIST_LINE_TEXT_INSET}
      renderItem={canvas => (
        <CanvasLine
          key={canvas.id}
          canvas={canvas}
          onPress={() =>
            router.push({
              pathname: '/(protected)/canvas',
              params: { channelId, canvasId: canvas.id, tab: 'canvas' },
            })
          }
        />
      )}
    />
  );
}

function CanvasLine({ canvas, onPress }: { canvas: CanvasRow; onPress: () => void }): ReactElement {
  const people = canvas.participants?.length ?? 0;
  const meta = [
    canvas.visibility === CanvasVisibility.PUBLIC ? 'Public' : 'Private',
    people > 0 ? `${people} ${people === 1 ? 'person' : 'people'}` : null,
    updatedAgo(canvas.updatedAt) ? `edited ${updatedAgo(canvas.updatedAt)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const title = canvas.title || 'Untitled canvas';

  return (
    <ListLine
      leading={<LetterTile text={title} icon={NotebookText} />}
      title={title}
      onPress={onPress}
    >
      <ListLineDetail>{meta}</ListLineDetail>
    </ListLine>
  );
}

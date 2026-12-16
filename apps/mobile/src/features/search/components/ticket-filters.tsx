import { Check, SquareKanban } from 'lucide-react-native';
import { useMemo, useState, type ReactElement } from 'react';
import { ScrollView, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import {
  PriorityBars,
  StatusGlyph,
} from '@/src/features/conversation/components/cards/ticket-card';
import {
  ticketPriorityMark,
  ticketStatusGlyph,
} from '@/src/features/conversation/model/ticket-card';
import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { BackHeader, OptionRow } from '@/src/ui/tray/parts';
import { queries } from '@/src/zero/queries';

import {
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  type FilterBoard,
  type TicketPriority,
  type TicketStatus,
} from '../filters';
import { chosenFirst, NoMatches, PickerFrame, PickRow } from './filter-pickers';

/** Several boards. */
export function BoardPicker({
  chosen,
  onToggle,
  onBack,
}: {
  chosen: readonly FilterBoard[];
  onToggle: (board: FilterBoard) => void;
  onBack: () => void;
}): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const [rows] = useCachedQuery(queries.getAllBoardsList());
  const [query, setQuery] = useState('');
  const found = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (rows ?? [])
      .map(board => ({ id: board.id, label: (board.name ?? '').trim() }))
      .filter(board => board.id && board.label && board.label.toLowerCase().includes(needle));
  }, [query, rows]);
  const boards = chosenFirst(chosen, found, query);
  const chosenIds = new Set(chosen.map(board => board.id));
  return (
    <PickerFrame
      title='Board'
      placeholder='Search boards'
      query={query}
      onQueryChange={setQuery}
      onBack={onBack}
    >
      {boards.map(board => (
        <PickRow
          key={board.id}
          label={board.label}
          selected={chosenIds.has(board.id)}
          leading={<SquareKanban size={20} color={foreground} strokeWidth={1.8} />}
          onPress={() => onToggle(board)}
        />
      ))}
      {boards.length === 0 ? <NoMatches /> : null}
    </PickerFrame>
  );
}

/** One priority, or any; picking one goes back by itself. */
export function PriorityView({
  chosen,
  onPick,
  onBack,
}: {
  chosen: TicketPriority;
  onPick: (priority: TicketPriority) => void;
  onBack: () => void;
}): ReactElement {
  const tick = useTick();
  return (
    <View className='px-3 pb-3 pt-4' style={{ flexShrink: 1 }}>
      <BackHeader title='Priority' onBack={onBack} />
      <ScrollView bounces={false} showsVerticalScrollIndicator={false} style={{ flexShrink: 1 }}>
        <OptionRow
          label='Any priority'
          highlighted={chosen === ''}
          {...(chosen === '' ? { trailing: tick } : {})}
          onPress={() => onPick('')}
        />
        {TICKET_PRIORITIES.map(option => {
          const selected = option.value === chosen;
          const mark = ticketPriorityMark(option.value);
          return (
            <OptionRow
              key={option.value}
              label={option.label}
              highlighted={selected}
              {...(mark ? { leading: <PriorityBars priority={mark} /> } : {})}
              {...(selected ? { trailing: tick } : {})}
              onPress={() => onPick(option.value)}
            />
          );
        })}
      </ScrollView>
    </View>
  );
}

/** Several stages a ticket can be at. */
export function StatusView({
  chosen,
  onToggle,
  onBack,
}: {
  chosen: readonly TicketStatus[];
  onToggle: (status: TicketStatus) => void;
  onBack: () => void;
}): ReactElement {
  const tick = useTick();
  return (
    <View className='px-3 pb-3 pt-4' style={{ flexShrink: 1 }}>
      <BackHeader title='Status' onBack={onBack} />
      <ScrollView bounces={false} showsVerticalScrollIndicator={false} style={{ flexShrink: 1 }}>
        {TICKET_STATUSES.map(option => {
          const selected = chosen.includes(option.value);
          return (
            <OptionRow
              key={option.value}
              label={option.label}
              highlighted={selected}
              leading={<StatusGlyph glyph={ticketStatusGlyph(option.value)} />}
              {...(selected ? { trailing: tick } : {})}
              onPress={() => onToggle(option.value)}
            />
          );
        })}
      </ScrollView>
    </View>
  );
}

function useTick(): ReactElement {
  const accent = useCSSVariable(cssVar('accent')) as string;
  return <Check size={20} color={accent} strokeWidth={2.5} />;
}

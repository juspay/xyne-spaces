import { useState, type ReactElement } from 'react';
import { useLocation } from 'react-router-dom';
import XyneAISidebar from '../../components/Chat/XyneAISidebar/XyneAISidebar';
import { Button } from '../../components/ui/Button/Button';
import { getRecordingDefaultLayout } from '../../hooks/useRecordingDefaultLayout';
import {
  usePaginatedOatsRecordings,
  type OatsRecordingEntry,
} from '../../hooks/usePaginatedOatsRecordings';
import {
  getRecordingStatus,
  sendRecordingEvent,
  useRecordingStore,
} from '../../hooks/useRecordingStore';
import { useSelf } from '../../hooks/useUsers';
import type { AskAIInitialContextSelections } from '../../machines/xyneAIMachine';
import { DEFAULT_RECORDING_TITLE, isOatsRecordingRow } from '../../utils/recordingUtils';

/** Starts an Oats recording (audio over a WebSocket, no LiveKit room). No-op while one is running. */
export function startOatsRecording(): void {
  const status = getRecordingStatus();
  if (status !== 'idle' && status !== 'error') return;
  sendRecordingEvent({ type: 'clearTranscripts' });
  sendRecordingEvent({
    type: 'startRecording',
    defaultLayout: getRecordingDefaultLayout(),
    transport: 'websocket',
  });
}

const DAY_MS = 24 * 60 * 60 * 1000;

type Row = OatsRecordingEntry;

/** Each suggestion attaches only those recordings, when clicked. */
const SUGGESTIONS: { query: string; pick: (rows: Row[]) => Row[] }[] = [
  {
    query: 'Sum up my last conversation in three bullets',
    pick: rows => rows.slice(0, 1),
  },
  {
    query: 'Catch me up on today’s conversations',
    pick: rows => rows.filter(row => row.startedAt >= new Date().setHours(0, 0, 0, 0)),
  },
  {
    query: 'What did I commit to, and to whom?',
    pick: rows => rows.filter(row => row.startedAt >= Date.now() - 7 * DAY_MS),
  },
  {
    query: 'Draft follow-ups for anything left open',
    pick: rows => rows.filter(row => row.startedAt >= Date.now() - 7 * DAY_MS),
  },
];

const greeting = (): string => {
  const hour = new Date().getHours();
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
};

/** "sayantan.paul" or "Sayantan Paul" → "Sayantan". */
const firstNameOf = (name: string | undefined): string => {
  const first = (name ?? '').split(/[\s._-]+/)[0] ?? '';
  return first.charAt(0).toUpperCase() + first.slice(1);
};

/**
 * What /oats shows with no recording open: Ask AI, in the page. Nothing is attached up front:
 * a typed question takes the recordings the user picks with + or @, and a suggestion attaches
 * the ones its window covers. A recording's own page still opens Ask AI in the side panel.
 */
function OatsHomeChat(): ReactElement {
  const firstName = firstNameOf(useSelf()?.name);
  const status = useRecordingStore(context => context.status);
  const isBusy = status !== 'idle' && status !== 'error';
  const { recordings } = usePaginatedOatsRecordings('created', null);

  const rows = recordings.filter(recording => isOatsRecordingRow(recording.metadata));
  const [context, setContext] = useState<AskAIInitialContextSelections | null>(null);
  const [ask, setAsk] = useState<{ query: string; nonce: number } | null>(null);

  const askAbout = (query: string, picked: Row[]): void => {
    setContext({
      canvases: [],
      recordings: picked.map(recording => ({
        id: recording.id,
        title: recording.title || DEFAULT_RECORDING_TITLE,
        externalId: recording.externalId,
        ...(recording.channelId ? { channelId: recording.channelId } : {}),
      })),
    });
    setAsk(current => ({ query, nonce: (current?.nonce ?? 0) + 1 }));
  };

  const suggestions = SUGGESTIONS.map(suggestion => ({
    ...suggestion,
    picked: suggestion.pick(rows),
  })).filter(suggestion => suggestion.picked.length > 0);

  const hero = (
    <div className='flex h-full flex-col items-center justify-center gap-8 px-6 py-10 text-center'>
      <header className='flex flex-col items-center gap-2.5'>
        <h1 className='font-serif text-[32px] font-normal leading-[1.2] tracking-[-0.01em] text-foreground text-balance'>
          {greeting()}
          {firstName && (
            <>
              , <em className='font-serif italic'>{firstName}</em>
            </>
          )}
        </h1>
        <p className='max-w-[40ch] font-serif text-base italic leading-relaxed text-muted-foreground text-balance'>
          {rows.length > 0
            ? 'Ask about what was said, decided or promised.'
            : 'Record a conversation, then come back and ask about it.'}
        </p>
      </header>

      {suggestions.length > 0 && (
        <ul className='flex max-w-[600px] flex-wrap justify-center gap-2'>
          {suggestions.map(suggestion => (
            <li key={suggestion.query}>
              <button
                type='button'
                onClick={() => askAbout(suggestion.query, suggestion.picked)}
                className='h-8 rounded-full border border-border px-3 text-[13px] text-muted-foreground transition-[color,border-color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)]:hover:border-muted-foreground/40 [@media(hover:hover)]:hover:text-foreground'
                data-track-category='Oats'
                data-track-name='ask_suggestion'
              >
                {suggestion.query}
              </button>
            </li>
          ))}
        </ul>
      )}

      <Button
        type='button'
        variant='outline'
        onClick={startOatsRecording}
        disabled={isBusy}
        className='h-10 gap-2.5 rounded-3xl px-5 text-sm font-semibold text-foreground shadow-xs transition-[background-color,border-color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)]:hover:border-primary/40 [@media(hover:hover)]:hover:bg-primary/5'
        data-track-category='Oats'
        data-track-name='start_recording_home'
      >
        <span aria-hidden='true' className='size-2.5 rounded-full bg-primary' />
        Start a new recording
      </Button>
    </div>
  );

  return (
    <div className='mx-auto flex h-full w-full max-w-3xl flex-col'>
      <XyneAISidebar
        channelId={null}
        variant='sidebar'
        startFreshChat
        hideHeader
        roomyContent
        trackSource='oats'
        composerPlaceholder='Ask anything, or type @ to pick recordings'
        initialContextSelections={context}
        {...(ask && { initialQuery: ask.query, autoSendNonce: ask.nonce })}
        emptyState={hero}
      />
    </div>
  );
}

/** Keyed on the navigation, so "New chat" (a fresh visit to /oats) starts a clean chat. */
export default function OatsHome(): ReactElement {
  const { key } = useLocation();
  return <OatsHomeChat key={key} />;
}

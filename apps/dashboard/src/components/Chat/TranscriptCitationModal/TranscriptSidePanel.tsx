import { Fragment, useCallback, useEffect, useMemo, useRef, type ReactElement } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import {
  ChevronDown,
  ChevronUp,
  CopyDefault,
  DownloadDown,
  FileText,
  Globe,
  MultipleCrossCancelDefault,
  Refresh,
  SearchBig,
  Spinner,
  Translate,
} from '@xyne/icons';
import { toast } from '@/utils/toast';
import { ORIGINAL_TRANSCRIPT_LANGUAGE, SUPPORTED_TRANSCRIPT_LANGUAGES } from '@xyne/shared';
import { Button } from '../../ui/Button/Button';
import { Tooltip } from '../../ui/Tooltip';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../ui/Select/SelectLegacy';
import { MarkedMomentDivider } from '../../Notetaker/MarkedMomentDivider';
import { useTextSearch } from '../../../hooks/useTextSearch';
import { HighlightedText } from '../../../routes/RecordingsScreen/components/HighlightedText';
import { cn } from '../../../utils/classNames';
import { sanitizeFilename } from '../../../utils/canvasExport';
import { Skeleton } from '@xyne/ui/components/skeleton';
import {
  CITATION_HIGHLIGHT,
  findTargetIndex,
  MARKER_HIGHLIGHT,
  markedMomentLineIndices,
  parseTranscript,
  type TranscriptLine,
} from './transcriptCache';

/** Stable identity so the memos below don't recompute for callers passing no moments. */
const NO_MARKED_MOMENTS: readonly number[] = [];

/** Fixed varying widths so the loading shimmer reads as transcript lines, not uniform bars. */
const TRANSCRIPT_SKELETON_ROWS: ReadonlyArray<readonly string[]> = [
  ['w-11/12'],
  ['w-4/5', 'w-2/3'],
  ['w-full'],
  ['w-3/4'],
  ['w-5/6', 'w-1/2'],
  ['w-2/3'],
  ['w-11/12', 'w-3/5'],
  ['w-4/5'],
];

/**
 * Which treatment the resolved line gets. `marker` is the amber one, for a line
 * reached from a decision/action marker on the recording timeline; `citation` is the
 * neutral default used by canvas citations and the plain "open transcript" button.
 */
export type TranscriptTargetHighlight = 'citation' | 'marker';

export interface TranscriptPanelTarget {
  timestamp?: string;
  speaker?: string;
  segment?: string | number;
  timestampSeconds?: number;
  highlight?: TranscriptTargetHighlight;
}

export interface TranscriptSidePanelProps {
  transcript: string;
  target?: TranscriptPanelTarget | null;
  openNonce?: number;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /**
   * Offsets, in seconds from the recording start, the user flagged while recording —
   * the `moment` entries of Call.markedItems. Each is resolved to the line being
   * spoken at that point and drawn as a divider above it.
   */
  markedTimestampsSeconds?: readonly number[];
  onClose: () => void;
  className?: string;
  title?: string;
  // Translation dropdown
  selectedLanguage?: string;
  onLanguageChange?: (language: string) => void;
  isTranslating?: boolean;
  /**
   * Name the speaker on every line. Defaults to doing so only when the transcript has
   * more than one speaker (a recording is one person); meetings pass true.
   */
  showSpeakers?: boolean;
}

export function TranscriptSidePanel({
  transcript,
  target,
  openNonce = 0,
  isLoading = false,
  error = null,
  onRetry,
  markedTimestampsSeconds = NO_MARKED_MOMENTS,
  onClose,
  className = '',
  title,
  selectedLanguage = ORIGINAL_TRANSCRIPT_LANGUAGE,
  onLanguageChange,
  isTranslating = false,
  showSpeakers: showSpeakersProp,
}: TranscriptSidePanelProps): ReactElement {
  const lineRefs = useRef(new Map<number, HTMLDivElement>());
  const lines = useMemo(() => parseTranscript(transcript), [transcript]);
  // A recording has one speaker, so naming every line adds nothing; a meeting has several.
  const showSpeakers = useMemo(
    () => showSpeakersProp ?? new Set(lines.map(line => line.speaker).filter(Boolean)).size > 1,
    [lines, showSpeakersProp],
  );
  const targetIndex = useMemo(
    () => findTargetIndex(lines, target?.segment, target?.timestamp, target?.timestampSeconds),
    [lines, target?.segment, target?.timestamp, target?.timestampSeconds],
  );
  const markedIndices = useMemo(
    () => markedMomentLineIndices(lines, markedTimestampsSeconds),
    [lines, markedTimestampsSeconds],
  );
  const targetHighlight = target?.highlight === 'marker' ? MARKER_HIGHLIGHT : CITATION_HIGHLIGHT;

  // Unparseable lines keep their raw text, so they stay searchable and readable.
  const getLineText = useCallback((line: TranscriptLine): string => line.text ?? line.raw, []);
  const search = useTextSearch({ items: lines, getText: getLineText });

  const { close: closeSearch } = search;
  useEffect(() => {
    if (targetIndex < 0) return;
    closeSearch();
  }, [targetIndex, openNonce, closeSearch]);

  useEffect(() => {
    if (targetIndex < 0) return;
    const frame = window.requestAnimationFrame(() => {
      lineRefs.current.get(targetIndex)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [targetIndex, openNonce]);

  const handleCopy = useCallback(async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(transcript);
      toast.success('Transcript copied');
    } catch {
      toast.error('Could not copy the transcript');
    }
  }, [transcript]);

  const handleDownload = useCallback((): void => {
    const languageLabel =
      selectedLanguage === ORIGINAL_TRANSCRIPT_LANGUAGE
        ? 'original'
        : (SUPPORTED_TRANSCRIPT_LANGUAGES.find(language => language.code === selectedLanguage)
            ?.label ?? selectedLanguage);
    const filename = `${sanitizeFilename(title ?? 'transcript')}-scribe-${sanitizeFilename(languageLabel)}.txt`;

    const blob = new Blob([transcript], { type: 'text/plain;charset=utf-8' });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(href), 0);
  }, [transcript, title, selectedLanguage]);

  const shouldReduceMotion = useReducedMotion();

  return (
    <motion.aside
      aria-label='Transcript'
      className={cn(
        'flex h-full w-full flex-col overflow-hidden border-l border-border/70 bg-background shadow-2xl',
        className,
      )}
      initial={{ x: '100%' }}
      animate={{ x: 0 }}
      exit={{ x: '100%' }}
      transition={
        shouldReduceMotion ? { duration: 0.15 } : { type: 'spring', stiffness: 380, damping: 34 }
      }
    >
      <header className='flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3'>
        <h2 className='truncate text-base font-semibold text-foreground'>Transcript</h2>
        <div className='flex shrink-0 items-center gap-1'>
          <Tooltip content='Copy transcript' side='bottom'>
            <Button
              type='button'
              variant='ghost'
              size='iconSm'
              onClick={() => void handleCopy()}
              className='text-muted-foreground hover:bg-muted hover:text-foreground rounded-xl'
              aria-label='Copy transcript'
              data-track-category='TranscriptPanel'
              data-track-name='copy_transcript'
            >
              <CopyDefault size={16} aria-hidden='true' />
            </Button>
          </Tooltip>
          <Tooltip content='Download transcript' side='bottom'>
            <Button
              type='button'
              variant='ghost'
              size='iconSm'
              onClick={handleDownload}
              className='text-muted-foreground hover:bg-muted hover:text-foreground rounded-xl'
              aria-label='Download transcript'
              data-track-category='TranscriptPanel'
              data-track-name='download_transcript'
            >
              <DownloadDown size={16} aria-hidden='true' />
            </Button>
          </Tooltip>
          <Tooltip content='Close transcript' side='bottom'>
            <Button
              type='button'
              variant='ghost'
              size='iconSm'
              onClick={onClose}
              className='text-muted-foreground hover:bg-muted hover:text-foreground rounded-xl'
              aria-label='Close transcript'
              data-track-category='TranscriptPanel'
              data-track-name='close_transcript'
            >
              <MultipleCrossCancelDefault size={16} aria-hidden='true' />
            </Button>
          </Tooltip>
        </div>
      </header>

      <div className='shrink-0 border-b border-border px-4 py-3'>
        <div className='flex items-center gap-2'>
          <div className='flex h-9 min-w-0 flex-1 items-center gap-1.5 rounded-xl border border-border bg-muted/45 px-3 text-muted-foreground focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20'>
            <SearchBig size={16} strokeWidth={2.2} className='shrink-0' aria-hidden='true' />
            <input
              type='text'
              value={search.query}
              onFocus={search.open}
              onChange={event => search.setQuery(event.target.value)}
              onKeyDown={search.handleKeyDown}
              placeholder='Search transcript...'
              aria-label='Search transcript'
              className='h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-hidden placeholder:text-muted-foreground'
              data-track-category='TranscriptPanel'
              data-track-name='search_transcript'
            />
            {search.query ? (
              <>
                <span className='shrink-0 text-xs tabular-nums'>
                  {search.matchCount > 0
                    ? `${search.currentIndex + 1} of ${search.matchCount}`
                    : 'No matches'}
                </span>
                <Button
                  type='button'
                  variant='ghost'
                  size='iconSm'
                  onClick={search.goToPrevious}
                  disabled={search.matchCount === 0}
                  className='size-6 rounded-full hover:bg-muted disabled:opacity-35'
                  aria-label='Previous match'
                  data-track-category='TranscriptPanel'
                  data-track-name='transcript_search_previous'
                >
                  <ChevronUp className='size-3.5' aria-hidden='true' />
                </Button>
                <Button
                  type='button'
                  variant='ghost'
                  size='iconSm'
                  onClick={search.goToNext}
                  disabled={search.matchCount === 0}
                  className='size-6 rounded-full hover:bg-muted disabled:opacity-35'
                  aria-label='Next match'
                  data-track-category='TranscriptPanel'
                  data-track-name='transcript_search_next'
                >
                  <ChevronDown className='size-3.5' aria-hidden='true' />
                </Button>
                <Button
                  type='button'
                  variant='ghost'
                  size='iconSm'
                  onClick={search.close}
                  className='size-6 rounded-full hover:bg-muted'
                  aria-label='Clear transcript search'
                  data-track-category='TranscriptPanel'
                  data-track-name='clear_transcript_search'
                >
                  <MultipleCrossCancelDefault className='size-3.5' aria-hidden='true' />
                </Button>
              </>
            ) : null}
          </div>
          {onLanguageChange ? (
            <Select
              value={selectedLanguage}
              onValueChange={onLanguageChange}
              disabled={isTranslating}
            >
              <SelectTrigger
                aria-label='Translate transcript'
                className='h-9 shrink-0 gap-1.5 rounded-xl border border-border bg-background px-3 text-sm font-medium text-foreground shadow-none hover:bg-muted'
                data-track-category='TranscriptPanel'
                data-track-name='translate_transcript'
              >
                {isTranslating ? (
                  <Spinner
                    size={16}
                    className='shrink-0 text-muted-foreground animate-spin!'
                    aria-hidden='true'
                  />
                ) : (
                  <Translate size={16} aria-hidden='true' />
                )}
                <SelectValue />
              </SelectTrigger>
              <SelectContent align='end'>
                <SelectItem value={ORIGINAL_TRANSCRIPT_LANGUAGE}>Original</SelectItem>
                {SUPPORTED_TRANSCRIPT_LANGUAGES.map(language => (
                  <SelectItem key={language.code} value={language.code}>
                    {language.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
      </div>

      <div className='thin-scrollbar min-h-0 flex-1 overflow-y-auto px-5 pb-6 pt-3'>
        {isLoading ? (
          <div className='space-y-2.5' aria-busy='true' aria-label='Loading transcript'>
            {TRANSCRIPT_SKELETON_ROWS.map((lineWidths, rowIndex) => (
              <div key={rowIndex} className='-mx-3 rounded-lg px-3 py-2.5'>
                <Skeleton className='mb-1.5 h-3 w-12' />
                <div className='space-y-1.5'>
                  {lineWidths.map((width, lineIndex) => (
                    <Skeleton key={lineIndex} className={`h-3.5 ${width}`} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {!isLoading && error ? (
          <div className='flex flex-col items-center gap-3 py-6 text-center'>
            <p className='text-sm text-destructive'>{error}</p>
            <div className='flex   gap-2'>
              {onRetry ? (
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  className='gap-1.5'
                  onClick={onRetry}
                >
                  <Refresh size={14} aria-hidden='true' />
                  Try again
                </Button>
              ) : null}
              {onLanguageChange && selectedLanguage !== ORIGINAL_TRANSCRIPT_LANGUAGE ? (
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  className='gap-1.5'
                  onClick={() => onLanguageChange(ORIGINAL_TRANSCRIPT_LANGUAGE)}
                >
                  <Globe size={14} aria-hidden='true' />
                  View original
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        {!isLoading && !error && lines.length === 0 ? (
          <div className='flex h-full min-h-[240px] flex-col items-center justify-center gap-3 text-center'>
            <div className='flex size-11 items-center justify-center rounded-xl bg-muted'>
              <FileText size={20} className='text-muted-foreground' aria-hidden='true' />
            </div>
            <div className='space-y-1'>
              <p className='text-sm font-medium text-foreground'>No transcript available</p>
              <p className='text-xs text-muted-foreground'>
                This call doesn&apos;t have a transcript to show yet.
              </p>
            </div>
          </div>
        ) : null}
        {!isLoading && !error && lines.length > 0 ? (
          <div className='space-y-2.5'>
            {lines.map((line, index) => (
              <Fragment key={index}>
                {markedIndices.has(index) && <MarkedMomentDivider />}
                <div
                  ref={element => {
                    if (element) lineRefs.current.set(index, element);
                    else lineRefs.current.delete(index);
                  }}
                  className={cn(
                    // Negative inline margin bleeds the highlight past the reading
                    // column, so a cited line reads as a band rather than a chip.
                    '-mx-3 rounded-lg px-3 py-2.5 transition-colors',
                    index === targetIndex ? targetHighlight : 'hover:bg-muted/40',
                  )}
                >
                  {line.timestamp || (showSpeakers && line.speaker) ? (
                    <span className='mb-0.5 flex items-baseline gap-2'>
                      {line.timestamp ? (
                        <span className='font-mono text-xs text-muted-foreground'>
                          {line.timestamp}
                        </span>
                      ) : null}
                      {showSpeakers && line.speaker ? (
                        <span className='truncate text-xs font-semibold text-foreground'>
                          {line.speaker}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                  <p className='text-sm leading-relaxed text-foreground/90'>
                    <HighlightedText
                      text={getLineText(line)}
                      matches={search.matches}
                      itemIndex={index}
                      currentMatchIndex={search.currentIndex}
                      matchRefs={search.matchRefs}
                      currentMatchClassName='bg-primary text-background in-data-[theme=midnight]:text-foreground py-0.5'
                      otherMatchClassName='bg-yellow-200 in-data-[theme=midnight]:bg-yellow-300 text-yellow-950 py-0.5'
                    />
                  </p>
                </div>
              </Fragment>
            ))}
          </div>
        ) : null}
      </div>
    </motion.aside>
  );
}

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { MotionConfig } from 'framer-motion';
import { SideSheet } from '../../ui/SideSheet';
import { fetchTranscriptCached } from './transcriptCache';
import { TranscriptSidePanel, type TranscriptTargetHighlight } from './TranscriptSidePanel';

export interface TranscriptCitationRef {
  callId: string;
  timestamp?: string;
  speaker?: string;
  segment?: string;
  /**
   * Offset from the first transcript line. Canvas citations resolve by `segment`; a
   * timeline marker has only this, so the panel takes the nearest line at or before.
   */
  timestampSeconds?: number;
  /** Line treatment. Defaults to the neutral citation block. */
  highlight?: TranscriptTargetHighlight;
  /** Moment offsets drawn as dividers, matching the timeline this came from. */
  markedTimestampsSeconds?: readonly number[];
}

type Listener = () => void;
type CitationHandler = (ref: TranscriptCitationRef) => boolean;

interface StoreState {
  isOpen: boolean;
  ref: TranscriptCitationRef | null;
  nonce: number;
}

class TranscriptCitationStore {
  private state: StoreState = { isOpen: false, ref: null, nonce: 0 };
  private listeners = new Set<Listener>();
  private handler: CitationHandler | null = null;

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /**
   Let inline transcript screens handle citations in their own panel, falling back to the modal when needed.
   */
  setHandler(handler: CitationHandler): () => void {
    this.handler = handler;
    return () => {
      if (this.handler === handler) this.handler = null;
    };
  }

  private notify(): void {
    this.listeners.forEach(fn => fn());
  }

  getSnapshot(): StoreState {
    return this.state;
  }

  open(ref: TranscriptCitationRef): void {
    if (this.handler?.(ref)) return;
    this.state = { isOpen: true, ref, nonce: this.state.nonce + 1 };
    this.notify();
  }

  close(): void {
    this.state = { ...this.state, isOpen: false };
    this.notify();
  }
}

export const transcriptCitationStore = new TranscriptCitationStore();

function useStore(): StoreState {
  const [snap, setSnap] = useState(() => transcriptCitationStore.getSnapshot());
  useEffect(() => {
    return transcriptCitationStore.subscribe(() => setSnap(transcriptCitationStore.getSnapshot()));
  }, []);
  return snap;
}

export function TranscriptCitationModal(): ReactElement | null {
  const { isOpen, ref, nonce } = useStore();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const loadedCallId = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen || !ref?.callId) return;
    let cancelled = false;
    const sameCall = loadedCallId.current === ref.callId;
    if (!sameCall) {
      setText(null);
      setLoading(true);
    }
    setError(null);
    fetchTranscriptCached(ref.callId)
      .then(data => {
        if (!cancelled) {
          setText(data ?? '');
          loadedCallId.current = ref.callId;
        }
      })
      .catch(() => {
        if (!cancelled) setError('Could not load the transcript for this call.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, ref?.callId]);

  if (!ref) return null;

  const close = (): void => transcriptCitationStore.close();

  // The sheet slides itself in; the panel's own slide would play a second time inside it.
  return (
    <SideSheet
      open={isOpen}
      onOpenChange={next => {
        if (!next) close();
      }}
      title='Transcript'
      width='min(100%, 560px)'
      zIndexClassName='z-70'
      overlayProps={{
        'aria-label': 'Close transcript',
        'data-track-category': 'TranscriptPanel',
        'data-track-name': 'close_transcript_backdrop',
      }}
      className='data-[swipe-direction=right]:rounded-none data-[swipe-direction=right]:border-l-0 data-[swipe-direction=right]:bg-background'
    >
      <MotionConfig reducedMotion='always'>
        <TranscriptSidePanel
          transcript={text ?? ''}
          target={{
            ...(ref.timestamp ? { timestamp: ref.timestamp } : {}),
            ...(ref.speaker ? { speaker: ref.speaker } : {}),
            ...(ref.segment ? { segment: ref.segment } : {}),
            ...(ref.timestampSeconds !== undefined
              ? { timestampSeconds: ref.timestampSeconds }
              : {}),
            ...(ref.highlight ? { highlight: ref.highlight } : {}),
          }}
          {...(ref.markedTimestampsSeconds
            ? { markedTimestampsSeconds: ref.markedTimestampsSeconds }
            : {})}
          openNonce={nonce}
          isLoading={loading}
          error={error}
          onClose={close}
        />
      </MotionConfig>
    </SideSheet>
  );
}

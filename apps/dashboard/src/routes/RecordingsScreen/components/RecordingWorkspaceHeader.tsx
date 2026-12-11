/**
 * RecordingWorkspaceHeader - Unified header for the active recording workspace.
 */

import { ReactElement, useEffect, useState } from 'react';
import { Podcast, Plus, ChevronDown, Columns2, Layers, AlignLeft } from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import type { RecordingLayout } from '../../../stores/recordingStore';
import {
  calculateRecordingElapsedMs,
  formatTime12Hour,
  formatElapsedTime,
} from '../../../utils/recordingUtils';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';

interface RecordingWorkspaceHeaderProps {
  /** Recording start timestamp */
  startTime: number | null;
  /** Whether recording is paused */
  isPaused: boolean;
  pauseStartedAt: number | null;
  accumulatedPausedMs: number;
  /** Whether a notes canvas exists */
  hasCanvas: boolean;
  /** Current layout of the recording workspace */
  activeLayout: RecordingLayout;
  /** Whether canvas is being created */
  isCreatingCanvas?: boolean;
  /** Callback to create a notes canvas */
  onCreateCanvas?: () => void;
  /** Callback to change the layout */
  onLayoutChange?: (layout: RecordingLayout) => void;
  /** Callback to minimize the transcript view */
  onMinimize?: () => void;
}

export function RecordingWorkspaceHeader({
  startTime,
  isPaused,
  pauseStartedAt,
  accumulatedPausedMs,
  hasCanvas,
  activeLayout,
  isCreatingCanvas = false,
  onCreateCanvas,
  onLayoutChange,
  onMinimize,
}: RecordingWorkspaceHeaderProps): ReactElement {
  const [elapsedTime, setElapsedTime] = useState('00:00');

  // Update elapsed time every second
  useEffect(() => {
    if (!startTime) return;

    const updateElapsed = (): void => {
      setElapsedTime(
        formatElapsedTime(
          calculateRecordingElapsedMs(startTime, pauseStartedAt, accumulatedPausedMs),
        ),
      );
    };

    updateElapsed();
    if (isPaused) return;

    const interval = setInterval(updateElapsed, 1000);
    return (): void => clearInterval(interval);
  }, [startTime, isPaused, pauseStartedAt, accumulatedPausedMs]);

  return (
    <div className='flex-none flex items-center justify-between gap-4 px-5 py-3 border-b border-input'>
      {/* Left side: Icon + Title + Status + Time */}
      <div className='flex items-center gap-3 min-w-0 flex-1'>
        {/* Podcast icon */}
        <span className='relative size-10 flex-none rounded-xl bg-destructive/10 flex items-center justify-center'>
          <Podcast className='size-5 text-destructive' strokeWidth={2} />
        </span>

        <div className='min-w-0'>
          {/* Title row with REC/PAUSED badge */}
          <div className='flex items-center gap-2'>
            <span className='font-semibold text-[15px] text-foreground tracking-tight whitespace-nowrap'>
              Note Taker Recording
            </span>
            {!isPaused && (
              <span className='inline-flex items-center gap-1.5 bg-destructive/10 text-destructive font-semibold font-mono text-[10px] tracking-wide px-2 py-0.5 rounded-md'>
                <span className='size-[5px] rounded-full bg-destructive animate-[rec-blink_1.1s_step-end_infinite]' />
                REC
              </span>
            )}
            {isPaused && (
              <span className='inline-flex items-center gap-1.5 bg-muted text-yellow-600 font-semibold text-[10px] tracking-wide px-2 py-0.5 rounded-md'>
                <span className='size-[5px] rounded-full bg-yellow-500' />
                PAUSED
              </span>
            )}
          </div>

          {/* Metadata row: elapsed · started */}
          <div className='flex items-center gap-2 text-xs text-muted-foreground mt-0.5 whitespace-nowrap'>
            <span className='font-semibold font-mono text-foreground/70 tracking-wide'>
              {elapsedTime}
            </span>
            <span className='size-[3px] rounded-full bg-muted-foreground/40' />
            {startTime && <span>Started {formatTime12Hour(startTime)}</span>}
          </div>
        </div>
      </div>

      {/* Right side: View switcher + Minimize */}
      <div className='flex items-center gap-2.5 flex-none'>
        {/* Layout switcher */}
        {hasCanvas ? (
          /* Three-tab switcher when canvas exists */
          <Tabs
            value={activeLayout}
            onValueChange={value => onLayoutChange?.(value as typeof activeLayout)}
          >
            <TabsList variant='enclosed' size='lg' aria-label='Layout'>
              <TabsTrigger
                value='transcript'
                className='flex-none'
                data-track-category='RecordingsScreen'
                data-track-name='switch_to_transcript'
                title='Transcript only'
              >
                <AlignLeft data-icon='inline-start' />
                Transcript
              </TabsTrigger>
              <TabsTrigger
                value='split'
                className='flex-none'
                data-track-category='RecordingsScreen'
                data-track-name='switch_to_split'
                title='Split view'
              >
                <Columns2 data-icon='inline-start' />
                Split
              </TabsTrigger>
              <TabsTrigger
                value='notes'
                className='flex-none'
                data-track-category='RecordingsScreen'
                data-track-name='switch_to_notes'
                title='Notes only'
              >
                <Layers data-icon='inline-start' />
                Notes
              </TabsTrigger>
            </TabsList>
          </Tabs>
        ) : (
          /* Transcript label + Create Notes button when no canvas */
          <div className='flex items-center gap-1 rounded-[11px] bg-muted p-[3px]'>
            <span className='flex h-8 items-center gap-1.5 rounded-lg bg-background px-3 text-[12.5px] font-semibold leading-none text-foreground shadow-[0_1px_3px_rgba(0,0,0,0.12)]'>
              <AlignLeft className='size-[15px]' />
              Transcript
            </span>
            {onCreateCanvas && (
              <Button
                variant='ghost'
                size='sm'
                onClick={onCreateCanvas}
                disabled={isCreatingCanvas}
                loading={isCreatingCanvas}
                className='h-8 gap-1 rounded-lg px-3 text-[12.5px] font-semibold text-muted-foreground hover:bg-action-primary hover:text-action-primary-foreground'
                data-track-category='RecordingsScreen'
                data-track-name='create_notes_canvas'
              >
                {!isCreatingCanvas && <Plus className='size-4' strokeWidth={2.2} />}
                Create Notes
              </Button>
            )}
          </div>
        )}

        {/* Minimize button */}
        {onMinimize && (
          <Button
            variant='outline'
            size='iconSm'
            onClick={onMinimize}
            title='Minimize recording'
            aria-label='Minimize recording'
            className='size-[34px] rounded-[9px] border-border bg-background text-muted-foreground shadow-none hover:bg-muted/40 hover:text-foreground/70'
            data-track-category='RecordingsScreen'
            data-track-name='minimize_transcript'
          >
            <ChevronDown className='size-[15px]' strokeWidth={2} />
          </Button>
        )}
      </div>
    </div>
  );
}

import { useState, type FC } from 'react';
import { toast } from 'sonner';
import { Button } from '../../ui/Button/Button';
import { meetBotErrorMessage, useMeetBot } from '../../../hooks/useMeetBot';
import { useMeetTranscripts } from '../../../hooks/useMeetTranscripts';
import type { MeetBotState } from '../../../services/clients/calendarApi';
import { cn } from '../../../utils/classNames';

/** What the bot is doing, in a few words. */
function statusText(status: MeetBotState['status']): string {
  switch (status) {
    case 'requested':
      return 'Xyne Automatic is on its way';
    case 'joining':
      return 'Xyne Automatic is joining';
    case 'waiting_room':
      return 'Xyne Automatic is waiting to be let in';
    case 'in_call':
      return 'Xyne Automatic is taking notes';
    case 'ended':
      return 'Xyne Automatic left the meeting';
    case 'failed':
      return "Xyne Automatic couldn't join";
  }
}

/** Why it left or couldn't join, when that helps (backend reasons; unknown ones show nothing). */
const REASON_TEXT = new Map<string, string>([
  ['meeting_ended', 'The meeting ended.'],
  ['alone', 'Everyone else had left.'],
  ['nobody_joined', 'No one else joined.'],
  ['stopped', 'It was asked to leave.'],
  ['cancelled', 'It was asked to leave.'],
  ['removed', 'Someone removed it from the meeting.'],
  ['denied', 'Someone declined its request to join.'],
  ['not_admitted', 'No one let it in.'],
  ['waiting_room_timeout', 'No one let it in.'],
  ['blocked', "This meeting doesn't allow it to join."],
  ['meeting_not_found', "Google Meet couldn't find this meeting."],
  ['bot_busy', 'It was busy in other meetings. Try again in a minute.'],
  ['bot_unreachable', "It couldn't be reached. Try again in a minute."],
  ['bot_lost', 'It lost its connection to the meeting.'],
  ['relay_disconnected', 'It lost its connection to the meeting.'],
  ['page_unresponsive', 'It lost its connection to the meeting.'],
  ['sso_failed', "It couldn't sign in to Google."],
  ['max_duration', 'The meeting ran past its time limit.'],
]);

const isLive = (bot: MeetBotState | null): bot is MeetBotState =>
  !!bot && bot.status !== 'ended' && bot.status !== 'failed';

/**
 * Xyne Automatic for a Google Meet on my calendar: whether it is in the meeting, and a
 * button to send it in or ask it to leave. Its notes land on this call afterwards.
 * Renders nothing unless the bot is switched on for this deployment. Sending it to a calendar
 * meeting needs "Google Meet transcripts" on (a pasted link doesn't); asking it to leave doesn't.
 */
export const MeetBotControl: FC<{ callId: string; isEnded: boolean }> = ({ callId, isEnded }) => {
  const { available, bot, send, stop, pending } = useMeetBot(callId, !isEnded);
  const { meetTranscripts } = useMeetTranscripts();
  const [error, setError] = useState<string | null>(null);
  if (!available || isEnded) return null;

  const run = (action: () => Promise<void>, success: string): void => {
    setError(null);
    action()
      .then(() => toast.success(success))
      .catch((requestError: unknown) => setError(meetBotErrorMessage(requestError)));
  };
  const live = isLive(bot);
  const reason = bot?.reason ? REASON_TEXT.get(bot.reason) : undefined;

  return (
    <div className='mt-2 rounded-lg border border-border bg-muted/30 p-2.5'>
      {bot && (
        <p className='text-xs font-medium text-foreground' role='status'>
          {statusText(bot.status)}
          {!live && reason && <span className='font-normal text-muted-foreground'> {reason}</span>}
          {bot.status === 'waiting_room' && (
            <span className='font-normal text-muted-foreground'> Let it in from the meeting.</span>
          )}
        </p>
      )}
      {error && (
        <p role='alert' className='mt-1 text-xs text-destructive'>
          {error}
        </p>
      )}
      {!live && !meetTranscripts ? (
        <p className={cn('text-xs text-muted-foreground', bot && 'mt-1')}>
          Turn on Google Meet transcripts in Settings → Preferences to send Xyne Automatic to your
          calendar meetings.
        </p>
      ) : (
        <Button
          variant='outline'
          disabled={pending}
          onClick={() =>
            live
              ? run(stop, 'Xyne Automatic is leaving the meeting')
              : run(send, 'Xyne Automatic is joining the meeting')
          }
          data-track-category='Calendar'
          data-track-name={live ? 'CALL_DETAIL_MEET_BOT_STOP' : 'CALL_DETAIL_MEET_BOT_SEND'}
          className='mt-2 h-8 w-full rounded-lg text-xs font-medium'
        >
          {live ? 'Ask Xyne Automatic to leave' : 'Send Xyne Automatic to take notes'}
        </Button>
      )}
    </div>
  );
};

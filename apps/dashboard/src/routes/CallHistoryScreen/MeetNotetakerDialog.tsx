import { useState, type FormEvent, type ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '../../components/ui/Button/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { useMeetTranscripts } from '../../hooks/useMeetTranscripts';
import { meetBotErrorMessage } from '../../hooks/useMeetBot';
import { sendMeetBotToLink, stopMeetBot } from '../../services/clients/calendarApi';
import { looksLikeMeetingLink } from '../../utils/meetNotetaker';

/** Whether Xyne Automatic (the Meet bot) is set up; the entry points hide when it isn't. */
export function useMeetNotetakerEnabled(): boolean {
  const { available, source } = useMeetTranscripts();
  return available && source === 'bot';
}

/** Sends Xyne Automatic to a meeting link; resolves false when the send failed. */
export function useSendMeetNotetaker(): {
  sending: boolean;
  send: (meetingUrl: string) => Promise<boolean>;
} {
  const navigate = useNavigate();
  const [sending, setSending] = useState(false);

  const stop = async (callId: string): Promise<void> => {
    try {
      await stopMeetBot(callId);
      toast.success('Xyne Automatic is leaving the meeting');
    } catch (error) {
      toast.error(meetBotErrorMessage(error));
    }
  };

  const send = async (meetingUrl: string): Promise<boolean> => {
    if (sending) return false;
    setSending(true);
    try {
      const { callId, externalId, joined } = await sendMeetBotToLink(meetingUrl.trim());
      const view = {
        label: 'View call',
        onClick: () => void navigate(`/calls/${externalId}/detail`),
      };
      if (joined) {
        toast.info("Xyne Automatic is already in this meeting. You'll get the notes too.", {
          action: view,
        });
      } else {
        toast.success('Xyne Automatic is joining the meeting', {
          action: view,
          cancel: { label: 'Stop', onClick: () => void stop(callId) },
        });
      }
      return true;
    } catch (error) {
      toast.error(meetBotErrorMessage(error));
      return false;
    } finally {
      setSending(false);
    }
  };

  return { sending, send };
}

/**
 * "Add Xyne Automatic to a Google Meet": paste a link, the bot joins, and my call for the
 * meeting shows at the top of Calls with its progress. Opened from the Calls page's
 * start-a-call options.
 */
export function MeetNotetakerDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): ReactElement {
  const [meetingUrl, setMeetingUrl] = useState('');
  const { sending, send } = useSendMeetNotetaker();
  const isValid = looksLikeMeetingLink(meetingUrl);

  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    if (!isValid || sending) return;
    void send(meetingUrl).then(sent => {
      if (!sent) return;
      setMeetingUrl('');
      onOpenChange(false);
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title='Add Xyne Automatic to a meeting'
      description='Paste a Google Meet link. Xyne Automatic joins and takes notes, and the transcript and summary show up in Calls.'
      className='rounded-xl sm:max-w-md'
    >
      <form onSubmit={onSubmit} className='flex flex-col gap-3'>
        <Input
          autoFocus
          variant='flat'
          value={meetingUrl}
          onChange={event => setMeetingUrl(event.target.value)}
          placeholder='Google Meet link'
          aria-label='Meeting link'
        />
        <div className='flex justify-end gap-2'>
          <Button type='button' variant='ghost' size='sm' onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type='submit'
            size='sm'
            disabled={!isValid}
            loading={sending}
            trackId='send_meet_notetaker'
            data-track-category='CALLS'
            data-track-name='send_meet_notetaker'
          >
            Send Xyne Automatic
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

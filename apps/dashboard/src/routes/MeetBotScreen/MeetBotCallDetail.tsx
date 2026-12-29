import type { ReactElement } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { isGoogleMeetCall } from '../../utils/meetNotetaker';
import { queries } from '../../zero/queries';
import CallDetailScreen from '../CallDetailScreen/CallDetailScreen';
import { MeetingAskTray } from './MeetingAskTray';

export interface OatsCallState {
  backTo?: string;
}

/**
 * Call screen inside Xyne Oats. Any non-Meet call pasted into this URL redirects to its
 * normal page; access control stays with the backend.
 */
export default function MeetBotCallDetail(): ReactElement {
  const { callId = '' } = useParams<{ callId: string }>();
  const backTo = (useLocation().state as OatsCallState | null)?.backTo;
  const [call] = useCachedQuery(queries.callByExternalId({ callId }), {
    enabled: Boolean(callId),
  });

  if (call && !isGoogleMeetCall(call)) {
    return <Navigate to={`/calls/${encodeURIComponent(callId)}/detail`} replace />;
  }
  return (
    <div className='flex h-full flex-col'>
      <div className='min-h-0 flex-1'>
        <CallDetailScreen
          backLabel={backTo?.endsWith('/past-calls') ? 'Past calls' : 'Xyne Oats'}
          backTo={backTo}
        />
      </div>
      {call && <MeetingAskTray call={call} />}
    </div>
  );
}

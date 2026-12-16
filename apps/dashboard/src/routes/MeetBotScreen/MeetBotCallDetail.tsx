import type { ReactElement } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { useCachedQuery } from '../../hooks/useCachedQuery';
import { isGoogleMeetCall, meetNotetakerFallbackTitle } from '../../utils/meetNotetaker';
import { queries } from '../../zero/queries';
import CallDetailScreen from '../CallDetailScreen/CallDetailScreen';
import { MeetingAskTray } from './MeetingAskTray';

/**
 * Call screen inside Meet Bot. Any non-Meet call pasted into this URL redirects to its
 * normal page; access control stays with the backend.
 */
export default function MeetBotCallDetail(): ReactElement {
  const { callId = '' } = useParams<{ callId: string }>();
  const [call] = useCachedQuery(queries.callByExternalId({ callId }), {
    enabled: Boolean(callId),
  });

  if (call && !isGoogleMeetCall(call)) {
    return <Navigate to={`/calls/${encodeURIComponent(callId)}/detail`} replace />;
  }
  return (
    <div className='flex h-full flex-col'>
      <div className='min-h-0 flex-1'>
        <CallDetailScreen backLabel='Meet Bot' />
      </div>
      {call && (
        <MeetingAskTray
          call={call}
          title={call.title || meetNotetakerFallbackTitle(call) || 'this meeting'}
        />
      )}
    </div>
  );
}

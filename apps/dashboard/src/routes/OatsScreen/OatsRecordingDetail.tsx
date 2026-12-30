import { lazy, type ReactElement } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

const RecordingDetailV2Screen = lazy(
  () => import('../RecordingDetailV2Screen/RecordingDetailV2Screen'),
);

/** One Oats recording, live or finished: Scribe's detail screen inside the Oats shell. */
export default function OatsRecordingDetail(): ReactElement {
  const { recordingId = '' } = useParams<{ recordingId: string }>();
  const navigate = useNavigate();

  return (
    <RecordingDetailV2Screen
      key={recordingId}
      embedded
      breadcrumbRoot='Oats'
      recordingId={recordingId}
      onBack={() => void navigate('/oats')}
    />
  );
}

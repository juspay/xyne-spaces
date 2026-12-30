import { ReactElement, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import axios from 'axios';
import { API_BASE_URL, DEEP_LINK_PROTOCOL } from '../../config';
import { apiInstance } from '../../services/clients/apiClient';
import { openOAuthUrl } from '../../utils/oauthRedirect';

type Outcome = 'working' | 'opened' | 'signed-out' | 'other-user' | 'expired' | 'failed';

const MESSAGES: Record<Outcome, string> = {
  working: 'Finishing the connection…',
  opened: 'Finishing in your browser. You can come back to Xyne once it is done.',
  'signed-out':
    'This browser is not signed in to Xyne as the person who started connecting. Finish in the Xyne app.',
  'other-user': 'Someone else started this connection, so nothing was connected.',
  expired: 'This connection has expired. Start connecting again.',
  failed: 'Could not finish the connection. Start connecting again.',
};

/**
 * Where a provider's OAuth callback lands first: the signed-in user approves it, and the backend
 * refuses anyone but the person who started connecting (services/connectApproval.ts).
 */
const ConnectFinishScreen = (): ReactElement => {
  const [searchParams] = useSearchParams();
  const [outcome, setOutcome] = useState<Outcome>('working');
  const id = searchParams.get('id') ?? '';
  const workspaceId = searchParams.get('workspaceId') ?? '';
  // Approval is single use, so ask once even when the effect runs twice.
  const asked = useRef(false);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    const approve = async (): Promise<void> => {
      try {
        const res = await apiInstance.post<{ path: string }>(
          `/connect-approvals/${encodeURIComponent(id)}`,
          undefined,
          // `_retry`: a 401 is shown here instead of sending this page to the login screen.
          { headers: { 'x-workspace-id': workspaceId }, _retry: true } as object,
        );
        openOAuthUrl(new URL(`${API_BASE_URL}${res.data.path}`, window.location.origin).href);
        setOutcome('opened');
      } catch (error) {
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        if (status === 401) setOutcome('signed-out');
        else if (status === 403) setOutcome('other-user');
        else if (status === 410) setOutcome('expired');
        else setOutcome('failed');
      }
    };
    void approve();
  }, [id, workspaceId]);

  // In the desktop app this screen replaced the app's own, and there is no tab to close: once there
  // is a result, say it and go back.
  useEffect(() => {
    if (!window.electronAPI || outcome === 'working') return;
    // One toast id, so a repeated run shows it once.
    if (outcome === 'opened')
      toast('Finishing the connection in your browser', { id: 'connect-finish' });
    else toast.error(MESSAGES[outcome], { id: 'connect-finish' });
    // 'default' is the app's first location: nothing to go back to.
    if (location.key === 'default') void navigate('/', { replace: true });
    else void navigate(-1);
  }, [outcome, location.key, navigate]);

  const appLink = `${DEEP_LINK_PROTOCOL}://connect-finish?${searchParams.toString()}`;

  return (
    <div className='flex min-h-screen flex-col items-center justify-center bg-background p-4 text-center'>
      <img src='/svgs/xyne.svg' alt='Xyne Logo' className='mb-8' />
      <p className='max-w-md text-muted-foreground' role='status'>
        {MESSAGES[outcome]}
      </p>
      {outcome === 'signed-out' && !window.electronAPI && (
        <a href={appLink} className='mt-4 text-primary hover:underline'>
          Open the Xyne app
        </a>
      )}
    </div>
  );
};

export default ConnectFinishScreen;

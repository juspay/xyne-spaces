import { ReactElement, ReactNode, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { useAuth } from '../../hooks/useAuth';
import { apiInstance } from '../../services/clients/apiClient';
import { Event, logger } from '../../utils/logger';
import { storePendingSdkSso } from '../../utils/pendingSdkSso';

/** A desktop app's sign-in waiting for its user (GET /oats/sign-in/:requestId). */
interface SignInRequest {
  app: string;
  deviceName: string | null;
  ip: string | null;
  createdAt: number;
  sessionExpiresIn: number;
}

type ScreenState =
  | 'loading'
  | 'consent'
  | 'allowed'
  | 'denied'
  | 'expired'
  | 'notEnabled'
  | 'error';

const SECONDS_PER_DAY = 86_400;

/** The app listens on this computer; the answer never goes anywhere else. */
export function isLoopbackAddress(address: string): boolean {
  try {
    const { protocol, hostname } = new URL(address);
    return protocol === 'http:' && hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

/** What a refusal means to the user; undefined when trying again may help. */
function screenOf(error: unknown): ScreenState | undefined {
  const status = (error as { response?: { status?: number } }).response?.status;
  if (status === 403) return 'notEnabled';
  return status === 404 ? 'expired' : undefined;
}

function Message({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <div className='text-center' role='status'>
      <h1 className='text-xl font-semibold mb-2'>{title}</h1>
      <p className='text-muted-foreground'>{children}</p>
    </div>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className='flex justify-between gap-4 py-2'>
      <dt className='text-muted-foreground shrink-0'>{label}</dt>
      <dd className='font-medium text-right break-words min-w-0'>{children}</dd>
    </div>
  );
}

/** Where the user of a desktop app (Xyne Oats) lets it sign in as them. */
export default function AppSignInScreen(): ReactElement {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { isAuthenticated, isLoading: authLoading, user } = useAuth();
  const [screen, setScreen] = useState<ScreenState>('loading');
  const [request, setRequest] = useState<SignInRequest | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);

  const requestId = searchParams.get('request');
  const address = `/oats/sign-in/${encodeURIComponent(requestId ?? '')}`;

  useEffect(() => {
    if (authLoading) return undefined;
    if (!requestId) {
      setScreen('expired');
      return undefined;
    }
    if (!isAuthenticated) {
      storePendingSdkSso(`/sdk-sso/app?request=${encodeURIComponent(requestId)}`);
      void navigate('/auth', { replace: true });
      return undefined;
    }
    let isCurrent = true;
    apiInstance
      .get<SignInRequest>(address)
      .then(({ data }) => {
        if (!isCurrent) return;
        setRequest(data);
        setScreen('consent');
      })
      .catch((error: unknown) => {
        if (isCurrent) setScreen(screenOf(error) ?? 'error');
      });
    return (): void => {
      isCurrent = false;
    };
  }, [authLoading, isAuthenticated, requestId, address, navigate]);

  const decide = async (approved: boolean): Promise<void> => {
    setIsSubmitting(true);
    setFailed(false);
    try {
      const { data } = await apiInstance.post<{ redirectTo: string }>(address, { approved });
      setScreen(approved ? 'allowed' : 'denied');
      if (isLoopbackAddress(data.redirectTo)) window.location.assign(data.redirectTo);
    } catch (error) {
      const refusal = screenOf(error);
      if (refusal) setScreen(refusal);
      else setFailed(true);
      logger.error(Event.SDK_SSO_AUTH_ERROR, { error });
    } finally {
      setIsSubmitting(false);
    }
  };

  const app = request?.app ?? 'The app';

  const renderContent = (): ReactElement => {
    switch (screen) {
      case 'loading':
        return <Message title='Checking the sign-in'>One moment.</Message>;
      case 'allowed':
        return (
          <Message title={`${app} is signed in`}>
            You can close this page and go back to the app.
          </Message>
        );
      case 'denied':
        return (
          <Message title='Sign-in denied'>
            {app} was not signed in. You can close this page.
          </Message>
        );
      case 'expired':
        return (
          <Message title='This sign-in has ended'>
            It took longer than five minutes or was already answered. Sign in again from the app.
          </Message>
        );
      case 'notEnabled':
        return (
          <Message title='This app is not turned on for you'>
            Ask an administrator of Xyne Spaces to turn it on, then sign in again from the app.
          </Message>
        );
      case 'error':
        return (
          <Message title='The sign-in could not be loaded'>Reload this page to try again.</Message>
        );
      case 'consent':
        return (
          <>
            <h1 className='text-xl font-semibold mb-2'>Sign in to {app}?</h1>
            <p className='text-muted-foreground mb-6'>
              {app} on your computer will be signed in as you, with the same access to Xyne Spaces
              that you have.
            </p>
            <dl className='text-sm border-y border-border divide-y divide-border mb-6'>
              <Detail label='Your account'>{user?.email ?? user?.name}</Detail>
              <Detail label='Computer'>{request?.deviceName ?? 'Not named'}</Detail>
              <Detail label='Network address'>{request?.ip ?? 'Unknown'}</Detail>
              <Detail label='Asked at'>
                {request ? new Date(request.createdAt).toLocaleTimeString() : ''}
              </Detail>
              <Detail label='Stays signed in for'>
                {Math.round((request?.sessionExpiresIn ?? 0) / SECONDS_PER_DAY)} days
              </Detail>
            </dl>
            <p className='text-sm mb-6'>
              Allow this only if you just started signing in from {app} yourself. If someone sent
              you this link, deny it.
            </p>
            {failed && (
              <p className='text-sm text-destructive mb-4' role='alert'>
                Your answer could not be sent. Try again.
              </p>
            )}
            <div className='flex gap-3'>
              <Button
                variant='outline'
                className='flex-1'
                disabled={isSubmitting}
                onClick={() => void decide(false)}
                trackId='app-sign-in-deny'
              >
                Deny
              </Button>
              <Button
                className='flex-1'
                disabled={isSubmitting}
                onClick={() => void decide(true)}
                trackId='app-sign-in-allow'
              >
                Allow
              </Button>
            </div>
          </>
        );
    }
  };

  return (
    <div className='min-h-screen flex items-center justify-center bg-background text-foreground p-4'>
      <div className='w-full max-w-md'>{renderContent()}</div>
    </div>
  );
}

import { FormEvent, ReactElement, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, KeyRound, MonitorSmartphone } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { useAuth } from '../../hooks/useAuth';
import {
  approveClawDesktopLink,
  approveThisBrowser,
  getClawLinkRequest,
  HttpError,
  isThisBrowserApproved,
  type ClawLinkRequest,
} from '../../services/claw/clawDevice';
import { isElectronApp } from '../../utils/electronApp';
import { storePendingLinkDevice } from '../../utils/pendingLinkDevice';
import { logger, Event as LogEvent } from '../../utils/logger';
import { linkApprovalErrorText, normalizeLinkCode } from './ClawLinkDeviceScreen.utils';

type ScreenState =
  | { step: 'loading' }
  | { step: 'ready'; request: ClawLinkRequest }
  | { step: 'approved' }
  | { step: 'gone' }
  | { step: 'error'; message: string };

const reasonOf = (err: unknown): string => (err instanceof HttpError ? err.reason : '');

/**
 * /link-device?request=<id>: the person's browser approving their desktop app. They type
 * the code the desktop app shows and approve with their passkey; the link in the URL alone
 * never approves anything.
 */
export default function ClawLinkDeviceScreen(): ReactElement {
  const [searchParams] = useSearchParams();
  const requestId = searchParams.get('request') ?? '';
  const navigate = useNavigate();
  const { user, isAuthenticated, isLoading: authLoading } = useAuth();
  const [state, setState] = useState<ScreenState>({ step: 'loading' });
  const [code, setCode] = useState('');
  const [browserApproved, setBrowserApproved] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!requestId) {
      setState({ step: 'gone' });
      return;
    }
    if (!isAuthenticated) {
      // Sign-in drops URL params: keep the request id, and the sign-in flow brings the person back.
      storePendingLinkDevice(requestId);
      void navigate('/auth', { replace: true });
      return;
    }
    let live = true;
    void (async (): Promise<void> => {
      try {
        const [request, approved] = await Promise.all([
          getClawLinkRequest(requestId),
          isThisBrowserApproved(),
        ]);
        if (!live) return;
        setBrowserApproved(approved);
        setState({ step: 'ready', request });
      } catch (err) {
        if (!live) return;
        const reason = reasonOf(err);
        if (reason === 'link-not-found' || reason === 'link-expired') setState({ step: 'gone' });
        else setState({ step: 'error', message: "Couldn't load this request. Try again." });
      }
    })();
    return (): void => {
      live = false;
    };
  }, [authLoading, isAuthenticated, requestId, navigate]);

  const normalized = normalizeLinkCode(code);

  const approve = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || normalized.length !== 8) return;
    setBusy(true);
    setError(null);
    const settingUpBrowser = !browserApproved;
    try {
      if (!browserApproved) {
        // This browser has no passkey or approval yet: set that up first, then approve the app.
        await approveThisBrowser({ email: user?.email, name: user?.name });
        setBrowserApproved(true);
        return;
      }
      await approveClawDesktopLink(requestId, normalized);
      setState({ step: 'approved' });
    } catch (err) {
      const reason = reasonOf(err);
      logger.warn(LogEvent.FRONTEND_ERROR, {
        type: 'claw_device',
        message: '[claw-device] approving the desktop app failed',
        context: [String(err)],
      });
      if (reason === 'link-not-found' || reason === 'link-expired') {
        setState({ step: 'gone' });
        return;
      }
      if (reason === 'no-passkey') setBrowserApproved(false);
      setError(linkApprovalErrorText(reason, settingUpBrowser));
    } finally {
      setBusy(false);
    }
  };

  const renderContent = (): ReactElement => {
    if (isElectronApp()) {
      return (
        <p className='text-center text-muted-foreground'>
          Open this link in your browser to approve the desktop app.
        </p>
      );
    }
    switch (state.step) {
      case 'loading':
        return (
          <div className='flex flex-col items-center gap-4'>
            <div className='animate-spin rounded-full h-8 w-8 border-b-2 border-primary'></div>
            <p className='text-muted-foreground'>Loading...</p>
          </div>
        );

      case 'gone':
        return (
          <div className='flex flex-col items-center gap-3 text-center'>
            <h1 className='text-2xl font-semibold'>This request has expired</h1>
            <p className='text-muted-foreground'>
              Start again from the desktop app to get a new code.
            </p>
          </div>
        );

      case 'error':
        return (
          <div className='flex flex-col items-center gap-3 text-center'>
            <h1 className='text-2xl font-semibold'>Something went wrong</h1>
            <p className='text-muted-foreground'>{state.message}</p>
          </div>
        );

      case 'approved':
        return (
          <div className='flex flex-col items-center gap-4 text-center'>
            <div className='w-16 h-16 rounded-full bg-green-500/10 flex items-center justify-center'>
              <CheckCircle2 className='w-8 h-8 text-green-500' />
            </div>
            <h1 className='text-2xl font-semibold'>Desktop app approved</h1>
            <p className='text-muted-foreground'>You can go back to the desktop app.</p>
          </div>
        );

      case 'ready': {
        const { request } = state;
        const minutesLeft = Math.max(0, Math.ceil((request.expiresAt * 1000 - Date.now()) / 60000));
        return (
          <form className='flex flex-col gap-6' onSubmit={e => void approve(e)}>
            <div className='flex flex-col items-center gap-4 text-center'>
              <div className='w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center'>
                <MonitorSmartphone className='w-8 h-8 text-primary' />
              </div>
              <div>
                <h1 className='text-2xl font-semibold mb-2'>
                  Approve {request.label} ({request.platform})
                </h1>
                <p className='text-sm text-muted-foreground'>
                  Requested at {new Date(request.createdAt * 1000).toLocaleTimeString()} · expires
                  in {minutesLeft} min
                </p>
              </div>
            </div>

            <div className='flex flex-col gap-2'>
              <label htmlFor='claw-link-code' className='text-sm font-medium'>
                Type the code shown in the desktop app
              </label>
              <Input
                id='claw-link-code'
                value={code}
                onChange={e => setCode(e.target.value)}
                placeholder='XXXX-XXXX'
                autoComplete='off'
                autoCapitalize='characters'
                spellCheck={false}
                autoFocus
                maxLength={12}
                className='font-mono text-lg tracking-widest text-center'
                disabled={busy}
              />
            </div>

            <p className='text-xs text-muted-foreground'>
              Only approve a desktop app you just opened yourself. If someone sent you this link,
              close this page.
            </p>

            {error && (
              <div className='w-full p-3 rounded-lg bg-destructive/10 text-destructive text-sm'>
                {error}
              </div>
            )}

            <Button type='submit' disabled={busy || normalized.length !== 8}>
              <KeyRound className='size-3.5' />
              {busy
                ? 'Waiting for your passkey…'
                : browserApproved
                  ? 'Approve'
                  : 'Set up this browser first'}
            </Button>
            {!browserApproved && (
              <p className='-mt-4 text-xs text-muted-foreground text-center'>
                This browser needs your passkey first. Then approve the desktop app.
              </p>
            )}
          </form>
        );
      }
    }
  };

  return (
    <div className='min-h-screen flex items-center justify-center bg-background p-4'>
      <div className='w-full max-w-md'>{renderContent()}</div>
    </div>
  );
}

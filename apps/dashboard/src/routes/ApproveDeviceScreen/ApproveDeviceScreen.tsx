import { FormEvent, ReactElement, ReactNode, useEffect, useState } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { approveDesktopApp, type PasskeyFailure } from '../../services/claw/clawDevice';
import { FAILURE_TEXT } from '../../components/ClawDeviceApproval/ClawDeviceApproval.utils';

/** Why the app wasn't approved, where this page says it differently from FAILURE_TEXT. */
const PROBLEM: Partial<Record<PasskeyFailure | 'wrong-code', string>> = {
  'passkey-cancelled': 'The passkey prompt was closed. Try again.',
  failed: "Couldn't approve the app. Try again.",
  'wrong-code': "That isn't the code your desktop app shows. Check it and try again.",
};

function Card({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <div className='flex min-h-screen items-center justify-center bg-background p-4'>
      <div className='flex w-full max-w-md flex-col gap-4 rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground'>
        <h1 className='text-xl font-semibold text-foreground'>{title}</h1>
        {children}
      </div>
    </div>
  );
}

/**
 * Approves the Xyne desktop app for Claw with the user's passkey, which the app can't use itself.
 * The app opens this page with its device key in the fragment; the user types the code the app
 * shows, so a link from someone else isn't approved by a click alone.
 */
export default function ApproveDeviceScreen(): ReactElement {
  const { isAuthenticated, isLoading, user } = useAuth();
  // Read once: the fragment is the app's, and nothing on this page changes it.
  const [{ key, member }] = useState(() => {
    const about = new URLSearchParams(window.location.hash.slice(1));
    return { key: about.get('key') ?? '', member: about.get('member') ?? '' };
  });
  // Another link opened in this tab changes only the fragment: start over with that one.
  useEffect(() => {
    const startOver = (): void => window.location.reload();
    window.addEventListener('hashchange', startOver);
    return (): void => window.removeEventListener('hashchange', startOver);
  }, []);
  const [code, setCode] = useState('');
  const [state, setState] = useState<'asking' | 'approving' | 'approved'>('asking');
  const [problem, setProblem] = useState<string | null>(null);

  const approve = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setProblem(null);
    setState('approving');
    const failed = await approveDesktopApp(key, code);
    setState(failed ? 'asking' : 'approved');
    if (failed) setProblem(PROBLEM[failed] ?? FAILURE_TEXT[failed as PasskeyFailure].text);
  };

  if (isLoading) return <Card title='One moment…'>{null}</Card>;
  if (!key) {
    return (
      <Card title='Nothing to approve'>
        <p>Open this page from the Xyne desktop app: choose “Approve this app” in Ask AI.</p>
      </Card>
    );
  }
  if (!isAuthenticated) {
    return (
      <Card title='Sign in first'>
        <p>Sign in to Spaces in this browser, then come back to this tab and continue.</p>
        <div className='flex gap-2'>
          <Button
            onClick={() => window.open('/auth', '_blank', 'noopener')}
            data-track-category='ask-ai'
            data-track-name='CLAW_APPROVE_APP_SIGN_IN'
          >
            Sign in
          </Button>
          <Button
            variant='outline'
            onClick={() => window.location.reload()}
            data-track-category='ask-ai'
            data-track-name='CLAW_APPROVE_APP_SIGNED_IN'
          >
            I&apos;ve signed in
          </Button>
        </div>
      </Card>
    );
  }
  if (member && user && member !== user.memberId) {
    return (
      <Card title='Signed in as someone else'>
        <p>
          The desktop app is signed in to another account. This browser is signed in as{' '}
          <span className='text-foreground'>{user.email ?? user.name}</span>. Sign in here with the
          same account and organization as the app, then open this page from the app again.
        </p>
      </Card>
    );
  }
  if (state === 'approved') {
    return (
      <Card title='App approved'>
        <p>Go back to the Xyne desktop app. It can use Claw for the next 30 days.</p>
        <p>You can remove it under Claw settings → Devices.</p>
      </Card>
    );
  }
  return (
    <Card title='Approve the Xyne desktop app?'>
      <p>
        It will be able to start Claw runs and open your chat history as{' '}
        <span className='text-foreground'>{user?.email ?? user?.name}</span>.
      </p>
      <p className='rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-700 dark:text-amber-300'>
        Only continue if you just chose “Approve this app” in your own desktop app. If someone sent
        you this link or a code, close this page.
      </p>
      <form onSubmit={e => void approve(e)} className='flex flex-col gap-3'>
        <label htmlFor='device-code' className='text-foreground'>
          Code shown in the desktop app
        </label>
        <Input
          id='device-code'
          value={code}
          onChange={e => setCode(e.target.value)}
          placeholder='XXXX-XXXX'
          autoComplete='off'
          autoFocus
          maxLength={12}
          aria-describedby={problem ? 'device-code-problem' : undefined}
          aria-invalid={!!problem}
          className='font-mono uppercase tracking-widest'
        />
        {problem && (
          <p id='device-code-problem' role='alert' className='text-destructive'>
            {problem}
          </p>
        )}
        <Button
          type='submit'
          disabled={state === 'approving' || code.trim().length < 8}
          data-track-category='ask-ai'
          data-track-name='CLAW_APPROVE_APP_CONFIRM'
        >
          {state === 'approving' ? 'Waiting for your passkey…' : 'Approve with passkey'}
        </Button>
      </form>
    </Card>
  );
}

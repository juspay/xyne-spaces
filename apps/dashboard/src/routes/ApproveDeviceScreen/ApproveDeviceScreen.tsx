import { FormEvent, ReactElement, ReactNode, useEffect, useState } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { approveDesktopApp, type PasskeyFailure } from '../../services/claw/clawDevice';
import { FAILURE_TEXT } from '../../components/ClawDeviceApproval/ClawDeviceApproval.utils';

/** Why the app wasn't approved, where this page says it differently from FAILURE_TEXT. */
const PROBLEM: Partial<Record<PasskeyFailure | 'wrong-code' | 'other-account', string>> = {
  'passkey-cancelled': 'The passkey prompt was closed. Try again.',
  failed: "Couldn't approve the app. Try again.",
  'wrong-code': "That isn't the code your desktop app shows. Check it and try again.",
  'other-account': 'This browser is now signed in as someone else. Reload this page.',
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
 * The app opens this page with its device key and its person in the fragment; the user types the
 * code the app shows.
 */
export default function ApproveDeviceScreen(): ReactElement {
  const { isAuthenticated, isLoading, user } = useAuth();
  // Read once: the fragment is the app's, and nothing on this page changes it.
  const [{ key, member, client }] = useState(() => {
    const about = new URLSearchParams(window.location.hash.slice(1));
    return {
      key: about.get('key') ?? '',
      member: about.get('member') ?? '',
      // A Spaces SDK or MCP client asking for Claw after its sign-in; else the desktop app.
      client: about.get('client') === 'sdk' ? ('sdk' as const) : ('desktop' as const),
    };
  });
  const what = client === 'sdk' ? 'the Spaces SDK or MCP' : 'the Xyne desktop app';
  const where = client === 'sdk' ? 'terminal or agent' : 'desktop app';
  // Another link opened in this tab changes only the fragment: start over with that one.
  useEffect(() => {
    const startOver = (): void => window.location.reload();
    window.addEventListener('hashchange', startOver);
    return (): void => window.removeEventListener('hashchange', startOver);
  }, []);
  const [code, setCode] = useState('');
  const [state, setState] = useState<'asking' | 'approving' | 'approved' | 'declined'>('asking');
  const [problem, setProblem] = useState<string | null>(null);

  const approve = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setProblem(null);
    setState('approving');
    const failed = await approveDesktopApp(key, member, code, client);
    setState(failed ? 'asking' : 'approved');
    if (failed === 'wrong-code')
      setProblem(`That isn't the code your ${where} shows. Check it and try again.`);
    else if (failed) setProblem(PROBLEM[failed] ?? FAILURE_TEXT[failed as PasskeyFailure].text);
  };

  // Never inside another page.
  if (window.top !== window.self) {
    return <Card title='Open this page in its own tab'>{null}</Card>;
  }
  if (isLoading) return <Card title='One moment…'>{null}</Card>;
  if (!key || !member) {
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
  if (!user?.memberId) {
    return (
      <Card title="Couldn't check your account">
        <p>Reload this page to try again.</p>
      </Card>
    );
  }
  if (member !== user.memberId) {
    return (
      <Card title='Signed in as someone else'>
        <p>
          The {where === 'desktop app' ? 'desktop app' : 'Spaces SDK or MCP'} is signed in to
          another account. This browser is signed in as{' '}
          <span className='text-foreground'>{user.email ?? user.name}</span>.
        </p>
        <p>
          Choose “Copy link” in the app and open the link in a browser or profile signed in to the
          app&apos;s account. Don&apos;t sign out here: that ends every Claw approval of this
          account.
        </p>
      </Card>
    );
  }
  if (state === 'approved') {
    return (
      <Card title='App approved'>
        <p>
          Go back to {what}. It can use Claw for 30 days, or until you sign out of Spaces in any
          browser.
        </p>
        <p>You can remove it in Claw settings, under Devices.</p>
      </Card>
    );
  }
  if (state === 'declined') {
    return (
      <Card title='Nothing was approved'>
        <p>You can close this page.</p>
      </Card>
    );
  }
  return (
    <Card title={`Approve ${what}?`}>
      <p>
        Whoever has the app showing this code will be able to start Claw runs and open your chat
        history as <span className='text-foreground'>{user.email ?? user.name}</span> for 30 days.
      </p>
      <p className='rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-700 dark:text-amber-300'>
        Only continue if you just asked for this in the {where} on your own computer. Nobody from
        Xyne or your company will ever send you a code or ask you to type one.
      </p>
      <form onSubmit={e => void approve(e)} className='flex flex-col gap-3'>
        <label htmlFor='device-code' className='text-foreground'>
          Code shown in the {where}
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
        <Button
          type='button'
          variant='outline'
          disabled={state === 'approving'}
          onClick={() => setState('declined')}
          data-track-category='ask-ai'
          data-track-name='CLAW_APPROVE_APP_DECLINE'
        >
          I didn&apos;t start this
        </Button>
      </form>
    </Card>
  );
}

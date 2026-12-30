import { FormEvent, ReactElement, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { FAILURE_TEXT } from '../../components/ClawDeviceApproval/ClawDeviceApproval.utils';
import {
  approveSdkClient,
  isDesktopApp,
  type PasskeyFailure,
} from '../../services/claw/clawDevice';

/* eslint-disable @typescript-eslint/naming-convention -- keyed by the device client's reason codes */
/** Where this page says a failure differently from FAILURE_TEXT. */
const PROBLEM: Partial<Record<PasskeyFailure | 'wrong-code', string>> = {
  'passkey-cancelled': 'The passkey prompt was closed. Try again.',
  failed: "Couldn't allow Claw. Try again.",
  'wrong-code': "That isn't the Claw code your terminal shows. Check it and try again.",
};
/* eslint-enable @typescript-eslint/naming-convention */

/**
 * The second, optional step of an SDK sign-in: letting the signed-in client use Claw. Shown only
 * after the sign-in is approved, for the device key the sign-in link carried in its fragment. The
 * user types the code the client shows for that key, and their passkey approves it
 * (clawDevice.ts approveSdkClient). Declining leaves the sign-in as it is.
 */
export function SdkClawApproval({
  deviceKey,
  account,
}: {
  deviceKey: string;
  account: string;
}): ReactElement {
  const [code, setCode] = useState('');
  const [state, setState] = useState<'asking' | 'approving' | 'approved' | 'declined'>('asking');
  const [problem, setProblem] = useState<string | null>(null);

  const approve = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setProblem(null);
    setState('approving');
    const failed = await approveSdkClient(deviceKey, code);
    setState(failed ? 'asking' : 'approved');
    if (failed) setProblem(PROBLEM[failed] ?? FAILURE_TEXT[failed as PasskeyFailure].text);
  };

  if (state === 'approved') {
    return (
      <div className='w-full rounded-lg border border-border p-4 text-sm text-muted-foreground space-y-1'>
        <p className='font-medium text-foreground'>Claw allowed</p>
        <p>
          That computer can use Claw for 30 days, or until you sign out of Spaces in any browser.
          You can remove it in Claw settings, under Devices.
        </p>
      </div>
    );
  }
  if (state === 'declined') {
    return (
      <p className='w-full text-sm text-muted-foreground'>
        Claw was not allowed. The sign-in still works for everything else.
      </p>
    );
  }
  if (isDesktopApp()) {
    return (
      <div className='w-full rounded-lg border border-border p-4 text-sm text-muted-foreground'>
        To also allow Claw on that computer, open this sign-in link in Chrome, Safari or Edge: Claw
        needs your passkey, which this app can&apos;t use.
      </div>
    );
  }

  return (
    <form
      onSubmit={e => void approve(e)}
      className='flex w-full flex-col gap-3 rounded-lg border border-border p-4 text-sm'
    >
      <p className='font-medium text-foreground'>Also allow Claw on that computer? (optional)</p>
      <p className='text-muted-foreground'>
        Whoever has the terminal or app showing this code will be able to start Claw runs and open
        your Claw chat history as <span className='text-foreground'>{account}</span> for 30 days.
      </p>
      <p className='rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-700 dark:text-amber-300'>
        Only continue if you just asked for this in a terminal or app on your own computer. Nobody
        from Xyne or your company will ever send you a code or ask you to type one.
      </p>
      <label htmlFor='sdk-claw-code' className='text-foreground'>
        Claw code shown in your terminal
      </label>
      <Input
        id='sdk-claw-code'
        value={code}
        onChange={e => setCode(e.target.value)}
        placeholder='XXXX-XXXX'
        autoComplete='off'
        maxLength={12}
        aria-describedby={problem ? 'sdk-claw-code-problem' : undefined}
        aria-invalid={!!problem}
        className='font-mono uppercase tracking-widest'
      />
      {problem && (
        <p id='sdk-claw-code-problem' role='alert' className='text-destructive'>
          {problem}
        </p>
      )}
      <div className='flex gap-3'>
        <Button
          type='button'
          variant='outline'
          className='flex-1'
          disabled={state === 'approving'}
          onClick={() => setState('declined')}
          data-track-category='sdk-sso'
          data-track-name='SDK_SSO_CLAW_DECLINE'
        >
          Not now
        </Button>
        <Button
          type='submit'
          className='flex-1'
          disabled={state === 'approving' || code.trim().length < 8}
          data-track-category='sdk-sso'
          data-track-name='SDK_SSO_CLAW_APPROVE'
        >
          {state === 'approving' ? 'Waiting for your passkey…' : 'Allow Claw with passkey'}
        </Button>
      </div>
    </form>
  );
}

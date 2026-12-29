import { ReactElement, useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import {
  useEncryptionBootstrap,
  CODE_LENGTH,
  ENTER_FULL_CODE,
  RESEND_COOLDOWN_MS,
  formatCountdown,
  normalizeCode,
  resendAvailableAt,
  resendOutcome,
  thrownNotice,
  verifyOutcome,
  type VerificationNotice,
  type VerificationOutcome,
} from '@xyne/shared/hooks';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { useAuth } from '../providers/AuthProvider';

const TRACK_CATEGORY = 'TransitKeyVerification';

/**
 * Shown in place of the app while this device's transit key waits for the code emailed to the
 * member (the encryption service's TRANSIT_KEY_OTP_MODE=enforce): Zero stays closed until the
 * key is verified. On the right code the bootstrap finishes and ZeroProvider replaces this screen with the app. Another tab
 * verifying does the same here (see useEncryptionBootstrap).
 */
export function TransitKeyVerification(): ReactElement | null {
  const { verification, submitVerificationCode, resendVerificationCode, reset } =
    useEncryptionBootstrap();
  const { logout } = useAuth();

  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [notice, setNotice] = useState<VerificationNotice | null>(null);
  const [closed, setClosed] = useState(false);
  const [resendBlocked, setResendBlocked] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const inputRef = useRef<HTMLInputElement>(null);
  // State updates land after the next render; this stops a second submit in between.
  const submitLock = useRef(false);

  const challengeId = verification?.challenge.challengeId;
  const expiresAt = verification?.challenge.expiresAt;
  // A new challenge (a resend here or in another tab) takes codes again. Its code can be resent only a minute after
  // it was sent, so count down to that instead of offering a resend the server refuses.
  useEffect(() => {
    setClosed(false);
    if (expiresAt === undefined) return;
    const current = Date.now();
    const availableAt = resendAvailableAt(expiresAt);
    setNow(current);
    setCooldownUntil(availableAt > current ? availableAt : null);
  }, [challengeId, expiresAt]);

  useEffect(() => {
    if (cooldownUntil === null) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= cooldownUntil) setCooldownUntil(null);
    }, 1000);
    return (): void => clearInterval(timer);
  }, [cooldownUntil]);

  if (!verification) return null;
  const { maskedEmail } = verification.challenge;
  const cooldownLeft = cooldownUntil === null ? 0 : Math.max(0, cooldownUntil - now);

  const focusCode = (select: boolean): void => {
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      if (select) inputRef.current?.select();
    });
  };

  const apply = (next: VerificationOutcome): void => {
    setNotice(next.notice);
    if (next.closed) setClosed(true);
    if (next.resendBlocked) setResendBlocked(true);
    if (next.cooldown) {
      const start = Date.now();
      setNow(start);
      setCooldownUntil(start + RESEND_COOLDOWN_MS);
    }
    if (next.clearCode) setCode('');
  };

  const submit = async (value: string): Promise<void> => {
    if (submitLock.current) return;
    if (value.length !== CODE_LENGTH) {
      setNotice(ENTER_FULL_CODE);
      focusCode(false);
      return;
    }
    submitLock.current = true;
    setSubmitting(true);
    setNotice(null);
    try {
      const result = await submitVerificationCode(value);
      // Verified: the bootstrap has finished and the app replaces this screen.
      if (result.status === 'verified') return;
      const next = verifyOutcome(result);
      apply(next);
      if (!next.closed) focusCode(true);
    } catch (err: unknown) {
      setNotice(thrownNotice(err));
      focusCode(false);
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  };

  const onCodeChange = (raw: string): void => {
    const next = normalizeCode(raw);
    const completed = next.length === CODE_LENGTH && code.length < CODE_LENGTH;
    setCode(next);
    if (completed) void submit(next);
  };

  const resend = async (): Promise<void> => {
    if (resending || cooldownLeft > 0 || resendBlocked) return;
    setResending(true);
    try {
      const next = resendOutcome(await resendVerificationCode(), maskedEmail);
      apply(next);
      if (!next.closed) focusCode(false);
    } catch (err: unknown) {
      setNotice(thrownNotice(err));
    } finally {
      setResending(false);
    }
  };

  const noticeId = 'transit-key-verification-notice';

  return (
    <div
      data-id='transit-key-verification'
      className='flex h-screen w-full items-center justify-center bg-background'
    >
      <div className='flex w-full max-w-md flex-col items-center space-y-6 px-4 text-center'>
        <ShieldCheck className='size-12 text-muted-foreground' aria-hidden='true' />
        <div className='space-y-2'>
          <h1 className='text-xl font-semibold text-foreground'>Verify this device</h1>
          <p className='text-md text-muted-foreground'>
            Your workspace is encrypted. Enter the {CODE_LENGTH}-digit code we sent to{' '}
            <span className='font-medium text-foreground'>{maskedEmail}</span> to finish setting up.
          </p>
        </div>

        {closed ? (
          <Button
            size='lg'
            onClick={() => reset()}
            className='w-full max-w-xs'
            trackId='transit_key_new_code'
            data-track-category={TRACK_CATEGORY}
            data-track-name='SendNewCode'
          >
            Send a new code
          </Button>
        ) : (
          <form
            className='flex w-full max-w-xs flex-col gap-3'
            onSubmit={e => {
              e.preventDefault();
              void submit(code);
            }}
          >
            <label htmlFor='transit-key-code' className='sr-only'>
              Verification code
            </label>
            <Input
              id='transit-key-code'
              ref={inputRef}
              value={code}
              onChange={e => onCodeChange(e.target.value)}
              disabled={submitting}
              autoFocus
              autoComplete='one-time-code'
              inputMode='numeric'
              placeholder={`${CODE_LENGTH}-digit code`}
              aria-invalid={notice?.tone === 'error'}
              aria-describedby={notice ? noticeId : undefined}
              className='h-11 text-center text-lg tracking-[0.5em]'
              data-track-category={TRACK_CATEGORY}
              data-track-name='CodeInput'
            />
            <Button
              size='lg'
              type='submit'
              loading={submitting}
              trackId='transit_key_verify'
              data-track-category={TRACK_CATEGORY}
              data-track-name='Verify'
            >
              {submitting ? 'Verifying…' : 'Verify'}
            </Button>
          </form>
        )}

        <p
          id={noticeId}
          aria-live='polite'
          className={
            notice?.tone === 'error'
              ? 'min-h-5 text-sm text-destructive'
              : 'min-h-5 text-sm text-muted-foreground'
          }
        >
          {notice?.text}
        </p>

        {!closed && !resendBlocked && (
          <p className='text-sm text-muted-foreground'>
            {cooldownLeft > 0 ? (
              <>Resend code in {formatCountdown(cooldownLeft)}</>
            ) : (
              <>
                {"Didn't get it?"}{' '}
                <Button
                  variant='link'
                  size='inline'
                  className='h-auto p-0'
                  loading={resending}
                  onClick={() => void resend()}
                  trackId='transit_key_resend'
                  data-track-category={TRACK_CATEGORY}
                  data-track-name='Resend'
                >
                  Resend code
                </Button>
              </>
            )}
          </p>
        )}

        <p className='text-sm text-muted-foreground'>
          Not you?{' '}
          <Button
            variant='link'
            size='inline'
            className='h-auto p-0'
            onClick={logout}
            trackId='transit_key_sign_out'
            data-track-category={TRACK_CATEGORY}
            data-track-name='SignOut'
          >
            Sign out
          </Button>
        </p>
      </div>
    </div>
  );
}

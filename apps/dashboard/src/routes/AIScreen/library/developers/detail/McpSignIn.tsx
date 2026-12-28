import { type ReactElement, useCallback, useEffect, useId, useState } from 'react';
import {
  CODE_LENGTH,
  ENTER_FULL_CODE,
  formatCountdown,
  normalizeCode,
  resendAvailableAt,
} from '@xyne/shared/hooks';
import { Input } from '@/components/ui/Input';
import type {
  SpacesMcpClaw,
  SpacesMcpCodeRequest,
  SpacesMcpSignInResult,
  SpacesMcpStatus,
} from '@/types/electron';
import { cn } from '@/utils/classNames';
import { spacesBaseUrl } from '../developerTools';
import { Callout, CodeBlock, InlineCode, Text } from './docPrimitives';

const MCP_PACKAGE = '@xyne/spaces-mcp';

/**
 * The desktop app's bridge to the MCP's sign-in, when it has one. Checked by
 * function rather than by "is this the desktop app": a desktop build from
 * before the bridge loads this same page.
 */
function desktopBridge(): {
  getStatus: () => Promise<SpacesMcpStatus>;
  signIn: NonNullable<NonNullable<Window['electronAPI']>['signInSpacesMcp']>;
  /** Absent in the first desktop builds with the bridge, which had no sign-out */
  signOut: NonNullable<Window['electronAPI']>['signOutSpacesMcp'];
  /** Key verification: absent in desktop builds before it, which never report `unverified` */
  verify: NonNullable<Window['electronAPI']>['verifySpacesMcpKey'];
  submitCode: NonNullable<Window['electronAPI']>['submitSpacesMcpCode'];
  resendCode: NonNullable<Window['electronAPI']>['resendSpacesMcpCode'];
  /** Claw approval: absent in desktop builds before it */
  approveClaw: NonNullable<Window['electronAPI']>['approveSpacesMcpClaw'];
  cancelClaw: NonNullable<Window['electronAPI']>['cancelSpacesMcpClaw'];
  openExternal: (url: string) => void;
} | null {
  const api = window.electronAPI;
  if (typeof api?.getSpacesMcpStatus !== 'function' || typeof api.signInSpacesMcp !== 'function') {
    return null;
  }
  return {
    getStatus: api.getSpacesMcpStatus,
    signIn: api.signInSpacesMcp,
    signOut: typeof api.signOutSpacesMcp === 'function' ? api.signOutSpacesMcp : undefined,
    verify: api.verifySpacesMcpKey,
    submitCode: api.submitSpacesMcpCode,
    resendCode: api.resendSpacesMcpCode,
    approveClaw: api.approveSpacesMcpClaw,
    cancelClaw: api.cancelSpacesMcpClaw,
    openExternal: api.openExternal,
  };
}

/** How often the page asks whether the Claw approval went through, while it waits. */
const CLAW_CHECK_MS = 5_000;

/**
 * Approving this computer for Xyne Claw, once the MCP is signed in: the code to enter on the
 * approval page the desktop app opened, or a button to start it.
 */
function ClawApproval({
  claw,
  busy,
  onAllow,
  onOpen,
  onNotNow,
}: {
  claw: SpacesMcpClaw | undefined;
  busy: boolean;
  onAllow: (() => void) | undefined;
  onOpen: (link: string) => void;
  onNotNow: (() => void) | undefined;
}): ReactElement | null {
  if (claw?.state === 'approved') {
    return (
      <p className='text-sm leading-[22px] text-foreground/80'>
        Claw is allowed on this computer, so your agents can use the Claw tools.
      </p>
    );
  }
  if (claw?.state === 'pending') {
    return (
      <div className='flex flex-col gap-2 border-t border-border pt-3'>
        <p className='text-sm leading-[22px] text-foreground/80'>
          To use the Claw tools, approve this computer on the page that opened in your browser:
          enter the code{' '}
          <span className='font-mono font-medium tracking-[0.2em] text-foreground'>
            {claw.code}
          </span>{' '}
          and confirm with your passkey. It works until {formatTime(claw.expiresAt)}.
        </p>
        <div className='flex flex-wrap gap-2'>
          <ActionButton
            label='Open the page again'
            onClick={() => onOpen(claw.link)}
            busy={busy}
            trackName='Spaces MCP: open Claw approval page'
          />
          {onNotNow && (
            <ActionButton
              label='Not now'
              onClick={onNotNow}
              busy={busy}
              trackName='Spaces MCP: Claw approval not now'
            />
          )}
        </div>
      </div>
    );
  }
  if (!onAllow) return null;
  return (
    <div className='flex flex-col gap-2 border-t border-border pt-3'>
      <p className='text-sm leading-[22px] text-foreground/80'>
        The Claw tools need this computer approved for Claw, once and every 30 days, with your
        passkey in a browser. Everything else works without it.
      </p>
      <ActionButton
        label='Allow Claw on this computer'
        onClick={onAllow}
        busy={busy}
        trackName='Spaces MCP: allow Claw from desktop app'
      />
    </div>
  );
}

function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** The sign-in, from a terminal: the only way in a browser. */
function TerminalSignIn({ baseUrl }: { baseUrl: string }): ReactElement {
  return (
    <>
      <Text>
        Ask your agent to run <InlineCode>spaces_login</InlineCode>, or run this once in a terminal.
        Either opens an approval page with a short code: check it matches, then approve.
      </Text>
      <CodeBlock
        code={`XYNE_SPACES_BASE_URL=${baseUrl} npx -y ${MCP_PACKAGE} login`}
        trackName='Spaces MCP: copy login command'
      />
      <Text>
        Spaces may then email you a 6-digit code to verify this computer. Enter it in the terminal,
        or, if your agent started the sign-in, on the page that opens in your browser. Never type it
        into the chat.
      </Text>
      <Callout tone='warning'>
        Never approve a sign-in link someone else sent you: approving gives whoever started it
        access to your account.
      </Callout>
    </>
  );
}

function ActionButton({
  label,
  onClick,
  busy,
  primary,
  trackName,
}: {
  label: string;
  onClick: () => void;
  busy: boolean;
  primary?: boolean;
  trackName: string;
}): ReactElement {
  return (
    <button
      type='button'
      onClick={onClick}
      disabled={busy}
      data-track-category='Developer tools'
      data-track-name={trackName}
      className={cn(
        'flex h-8 w-fit items-center rounded-lg px-3 text-xs font-medium transition-opacity disabled:opacity-60',
        primary
          ? 'bg-primary text-primary-foreground hover:opacity-90'
          : 'border border-border text-foreground hover:bg-muted',
      )}
    >
      {label}
    </button>
  );
}

/**
 * Where the emailed code is entered, with the same rules as the app's own device verification
 * (TransitKeyVerification): submitted once complete, resent at most once a minute.
 */
function CodeEntry({
  code,
  busy,
  onSubmit,
  onResend,
}: {
  code: SpacesMcpCodeRequest;
  busy: boolean;
  onSubmit: (value: string) => void;
  onResend: () => void;
}): ReactElement {
  const inputId = useId();
  const noticeId = useId();
  const [value, setValue] = useState('');
  const [incomplete, setIncomplete] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const resendAt = resendAvailableAt(code.expiresAt);
  const waiting = now < resendAt;

  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return (): void => clearInterval(timer);
  }, [waiting]);

  // A new code replaces the one typed so far
  useEffect(() => {
    setValue('');
    setIncomplete(false);
    setNow(Date.now());
  }, [code.expiresAt]);

  const submit = (next: string): void => {
    if (busy) return;
    if (next.length !== CODE_LENGTH) {
      setIncomplete(true);
      return;
    }
    setIncomplete(false);
    onSubmit(next);
  };

  const onChange = (raw: string): void => {
    const next = normalizeCode(raw);
    const completed = next.length === CODE_LENGTH && value.length < CODE_LENGTH;
    setValue(next);
    if (completed) submit(next);
  };

  const attempts = code.attemptsLeft;
  const notice = incomplete
    ? ENTER_FULL_CODE.text
    : code.wrongCode
      ? `That code isn't right.${
          attempts === undefined ? '' : ` ${attempts} ${attempts === 1 ? 'try' : 'tries'} left.`
        }`
      : null;

  return (
    <form
      className='flex flex-col gap-2'
      onSubmit={e => {
        e.preventDefault();
        submit(value);
      }}
    >
      <label htmlFor={inputId} className='text-sm leading-[22px] text-foreground/80'>
        Enter the {CODE_LENGTH}-digit code sent to{' '}
        <span className='font-medium text-foreground'>{code.maskedEmail}</span>. It works until{' '}
        {formatTime(code.expiresAt)}.
      </label>
      <div className='flex flex-wrap items-center gap-2'>
        <Input
          id={inputId}
          value={value}
          onChange={e => onChange(e.target.value)}
          disabled={busy}
          autoFocus
          autoComplete='one-time-code'
          inputMode='numeric'
          placeholder={`${CODE_LENGTH}-digit code`}
          aria-invalid={notice !== null}
          aria-describedby={noticeId}
          className='h-8 w-40 text-center tracking-[0.3em]'
          data-track-category='Developer tools'
          data-track-name='Spaces MCP: verification code'
        />
        <button
          type='submit'
          disabled={busy}
          data-track-category='Developer tools'
          data-track-name='Spaces MCP: submit verification code'
          className='flex h-8 w-fit items-center rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-60'
        >
          Verify
        </button>
        {waiting ? (
          <span className='text-xs text-muted-foreground'>
            Resend code in {formatCountdown(resendAt - now)}
          </span>
        ) : (
          <button
            type='button'
            onClick={onResend}
            disabled={busy}
            data-track-category='Developer tools'
            data-track-name='Spaces MCP: resend verification code'
            className='text-xs font-medium text-primary hover:underline disabled:opacity-60'
          >
            Resend code
          </button>
        )}
      </div>
      <p id={noticeId} aria-live='polite' className='text-xs text-destructive'>
        {notice}
      </p>
    </form>
  );
}

/** What the saved session's state means, in a sentence. */
function describeStatus(status: SpacesMcpStatus): {
  tone: 'ok' | 'warn' | 'neutral';
  text: string;
} {
  switch (status.state) {
    case 'signed_in':
      return {
        tone: 'ok',
        text:
          `Signed in${status.user ? ` as ${status.user.name} (${status.user.email})` : ''} until ` +
          `${formatTime(status.until)}${status.renewsAutomatically ? ', renewed automatically' : ''}` +
          `${status.storedIn ? `. Kept in ${status.storedIn}` : ''}.`,
      };
    case 'unverified':
      return {
        tone: 'warn',
        text: status.code
          ? 'Signed in. Enter the emailed code to finish.'
          : 'Signed in, but this computer is not verified yet, so your agents cannot use the sign-in.',
      };
    case 'signed_out':
      return { tone: 'neutral', text: 'Not signed in on this computer.' };
    case 'expired':
      return { tone: 'warn', text: `The session expired on ${formatTime(status.expiredAt)}.` };
    case 'invalid':
      return {
        tone: 'warn',
        text: 'Spaces no longer accepts the saved session. It was signed out, or your access changed.',
      };
    case 'other_deployment':
      return { tone: 'warn', text: `Signed in to a different Spaces (${status.baseUrl}).` };
    case 'unreachable':
      return { tone: 'warn', text: `Couldn't check: ${status.message}` };
    case 'unavailable':
      return { tone: 'neutral', text: 'Sign-in status is only available in the main window.' };
  }
}

/**
 * Step 2 of the MCP page. In the desktop app: the saved session's status,
 * one-click sign-in and sign-out, and the emailed code. Elsewhere: how to sign in from the agent or a
 * terminal.
 */
export function McpSignIn(): ReactElement {
  const baseUrl = spacesBaseUrl();
  // Read once: the bridge does not change while the page is open
  const [bridge] = useState(desktopBridge);
  const [status, setStatus] = useState<SpacesMcpStatus | null>(null);
  const [busy, setBusy] = useState<
    'checking' | 'signing-in' | 'verifying' | 'sending' | 'signing-out' | 'claw' | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const check = useCallback(async (): Promise<void> => {
    if (!bridge) return;
    setBusy('checking');
    setError(null);
    setNotice(null);
    try {
      setStatus(await bridge.getStatus());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }, [bridge]);

  useEffect(() => {
    void check();
  }, [check]);

  // While the Claw approval waits, look again now and then, so the page shows when it went through
  const clawPending = status?.state === 'signed_in' && status.claw?.state === 'pending';
  useEffect(() => {
    if (!bridge || !clawPending) return;
    const timer = setInterval(() => {
      void bridge
        .getStatus()
        .then(setStatus)
        .catch(() => undefined);
    }, CLAW_CHECK_MS);
    return (): void => clearInterval(timer);
  }, [bridge, clawPending]);

  /** A step of signing in: shows the status it leads to, and why it failed. Resolves with whether it worked. */
  const run = async (
    step: 'signing-in' | 'verifying' | 'sending' | 'claw',
    call: (() => Promise<SpacesMcpSignInResult>) | undefined,
  ): Promise<boolean> => {
    if (!call) return false;
    setBusy(step);
    setError(null);
    setNotice(null);
    try {
      const result = await call();
      if (result.status) setStatus(result.status);
      if (!result.ok) setError(result.message);
      return result.ok;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const resend = async (maskedEmail: string): Promise<void> => {
    if (await run('sending', bridge?.resendCode))
      setNotice(`A new code was sent to ${maskedEmail}.`);
  };

  const notNow = async (): Promise<void> => {
    if (!bridge?.cancelClaw) return;
    try {
      setStatus(await bridge.cancelClaw());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const signOut = async (): Promise<void> => {
    if (!bridge?.signOut) return;
    setBusy('signing-out');
    setError(null);
    setNotice(null);
    try {
      const result = await bridge.signOut();
      if (result.ok) {
        setStatus(result.status);
        if (result.notice) setNotice(result.notice);
      } else {
        setError(result.message);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  if (!bridge || status?.state === 'unavailable') {
    return (
      <>
        <TerminalSignIn baseUrl={baseUrl} />
        {!bridge && (
          <Text>
            In the Xyne Spaces desktop app, this step is one click and shows whether you are signed
            in.
          </Text>
        )}
      </>
    );
  }

  const described = status ? describeStatus(status) : null;
  const unverified = status?.state === 'unverified';
  const code = unverified ? status.code : undefined;
  const { submitCode } = bridge;
  const signedIn = status?.state === 'signed_in' || unverified;
  // Any saved session, working or not, can be signed out
  const hasSession = status !== null && status.state !== 'signed_out';

  return (
    <>
      <Text>
        Signs the MCP in as you, on this computer, for every agent you have connected. The sign-in
        is kept in your computer&apos;s credential store (the macOS Keychain, Windows DPAPI or the
        Linux keyring), never in a file, and agents already running pick it up on their next
        request. Spaces may email you a 6-digit code to verify this computer, once for each sign-in.
        Signing in again or signing out ends the previous sign-in.
      </Text>
      <div className='flex w-full flex-col gap-3 rounded-2xl border border-border bg-card p-4'>
        <div className='flex items-start gap-2 text-sm leading-[22px]'>
          <span
            aria-hidden
            className={cn(
              'mt-2 size-2 shrink-0 rounded-full',
              described?.tone === 'ok'
                ? 'bg-emerald-500'
                : described?.tone === 'warn'
                  ? 'bg-amber-500'
                  : 'bg-muted-foreground/40',
            )}
          />
          <span className='text-foreground/80' role='status'>
            {busy === 'checking' && !status
              ? 'Checking…'
              : busy === 'signing-in'
                ? 'Signing in…'
                : busy === 'verifying'
                  ? 'Verifying…'
                  : busy === 'sending'
                    ? 'Sending a new code…'
                    : busy === 'signing-out'
                      ? 'Signing out…'
                      : busy === 'claw'
                        ? 'Opening the Claw approval page…'
                        : (described?.text ?? 'Checking…')}
          </span>
        </div>
        {status?.state === 'signed_in' && (
          <ClawApproval
            claw={status.claw}
            busy={busy !== null}
            onAllow={bridge.approveClaw && ((): void => void run('claw', bridge.approveClaw))}
            onOpen={link => bridge.openExternal(link)}
            onNotNow={bridge.cancelClaw && ((): void => void notNow())}
          />
        )}
        {code && (
          <CodeEntry
            code={code}
            busy={busy !== null}
            onSubmit={value => void run('verifying', submitCode && (() => submitCode(value)))}
            onResend={() => void resend(code.maskedEmail)}
          />
        )}
        <div className='flex flex-wrap gap-2'>
          {unverified && !code && (
            <ActionButton
              label='Verify this computer'
              onClick={() => void run('verifying', bridge.verify)}
              busy={busy !== null}
              primary
              trackName='Spaces MCP: verify key from desktop app'
            />
          )}
          <ActionButton
            label={signedIn ? 'Sign in again' : 'Sign in Spaces MCP'}
            onClick={() => void run('signing-in', bridge.signIn)}
            busy={busy !== null}
            primary={!signedIn}
            trackName='Spaces MCP: sign in from desktop app'
          />
          <ActionButton
            label='Check again'
            onClick={() => void check()}
            busy={busy !== null}
            trackName='Spaces MCP: check sign-in status'
          />
          {hasSession && bridge.signOut && (
            <ActionButton
              label='Sign out'
              onClick={() => void signOut()}
              busy={busy !== null}
              trackName='Spaces MCP: sign out from desktop app'
            />
          )}
        </div>
      </div>
      {error && <Callout tone='warning'>{error}</Callout>}
      {notice && <Callout>{notice}</Callout>}
      <Text>
        If a client&apos;s MCP config sets <InlineCode>XYNE_SPACES_COOKIE</InlineCode>, remove it:
        the MCP no longer reads it.
      </Text>
    </>
  );
}

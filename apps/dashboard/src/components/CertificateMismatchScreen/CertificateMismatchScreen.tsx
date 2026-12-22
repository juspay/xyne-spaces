import { ReactElement, useSyncExternalStore } from 'react';
import { ShieldAlert } from 'lucide-react';
import { Button } from '../ui/Button/Button';
import { authActor } from '../../machines/authMachine';
import { usePlatform } from '../../hooks/usePlatform';
import {
  clearCertificateMismatch,
  getCertificateMismatch,
  subscribeCertificateMismatch,
} from '../../stores/certificateMismatchStore';
import { endServerSession, enrollmentUrl } from './CertificateMismatchScreen.utils';

/**
 * Shown on the backend's CERTIFICATE_USER_MISMATCH 403: sign in as the device's account, or re-enroll it. On
 * CERTIFICATE_MISSING it only offers a reload: re-enrolling would delete a certificate that may be fine.
 */
export function CertificateMismatchScreen(): ReactElement | null {
  const mismatch = useSyncExternalStore(
    subscribeCertificateMismatch,
    getCertificateMismatch,
    getCertificateMismatch,
  );
  const { isElectron } = usePlatform();

  if (!mismatch) return null;

  const { missing, certificateEmail: enrolled } = mismatch;
  const current = mismatch.userEmail ?? 'this account';
  const webEnrollUrl = isElectron ? null : enrollmentUrl();
  // Older Electron builds don't have the re-enroll call.
  const canReEnroll = isElectron ? !!window.electronAPI?.reEnrollDevice : !!webEnrollUrl;

  // The 403 on /auth/validate leaves the auth machine signed out, where it ignores a plain LOGOUT.
  const handleSignIn = async (): Promise<void> => {
    await endServerSession();
    clearCertificateMismatch();
    authActor.send({ type: 'LOGOUT', skipApi: true });
  };
  const handleReEnroll = async (): Promise<void> => {
    if (isElectron) {
      await window.electronAPI?.reEnrollDevice?.();
    } else if (webEnrollUrl) {
      window.location.assign(webEnrollUrl);
    }
  };

  return (
    <div
      data-slot='certificate-mismatch-screen'
      role='alertdialog'
      aria-labelledby='certificate-mismatch-title'
      className='fixed inset-0 z-99999 flex flex-col overflow-hidden bg-background'
    >
      <header className='flex w-full shrink-0 items-center py-4 pl-4 pr-3'>
        <img src='/svgs/xyne.svg' alt='Xyne' className='h-3.5 w-auto' draggable='false' />
      </header>

      <main className='flex flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-10'>
        <div className='flex w-full max-w-md flex-col items-center gap-6 text-center'>
          <div className='flex size-14 items-center justify-center rounded-2xl bg-warning/15'>
            <ShieldAlert className='size-7 text-warning' />
          </div>

          <div className='flex flex-col gap-2'>
            <h1 id='certificate-mismatch-title' className='text-lg font-semibold text-foreground'>
              {missing
                ? "We couldn't check this device's certificate"
                : 'This device is enrolled to another account'}
            </h1>
            <p className='text-sm text-muted-foreground'>
              {missing ? (
                'Reload to try again. If this keeps happening, contact your admin.'
              ) : enrolled ? (
                <>
                  This device&apos;s certificate belongs to{' '}
                  <strong className='text-foreground'>{enrolled}</strong>, but you are signed in as{' '}
                  <strong className='text-foreground'>{current}</strong>.
                </>
              ) : (
                <>
                  This device&apos;s certificate does not belong to{' '}
                  <strong className='text-foreground'>{current}</strong>.
                </>
              )}
            </p>
          </div>

          <div className='flex w-full flex-col gap-3'>
            {missing ? (
              <Button
                trackAction={() => window.location.reload()}
                trackId='certificate_missing_reload'
              >
                Reload
              </Button>
            ) : (
              <Button trackAction={handleSignIn} trackId='certificate_mismatch_sign_in'>
                {enrolled
                  ? `Sign in as ${enrolled}`
                  : 'Sign in with the account that enrolled this device'}
              </Button>
            )}
            {!missing && canReEnroll && (
              <Button
                variant='outline'
                trackAction={handleReEnroll}
                trackId='certificate_mismatch_re_enroll'
              >
                Re-enroll this device as {current}
              </Button>
            )}
          </div>

          {!missing && !isElectron && webEnrollUrl && (
            <ol className='w-full list-decimal space-y-1 pl-5 text-left text-sm text-muted-foreground'>
              <li>
                Remove the certificate
                {enrolled ? (
                  <strong className='text-foreground'> Xyne Spaces - {enrolled}</strong>
                ) : null}{' '}
                from Keychain Access (macOS) or your browser&apos;s certificate manager.
              </li>
              <li>Enroll this device on the enrollment page.</li>
              <li>Quit and reopen the browser, so it offers the new certificate.</li>
            </ol>
          )}
        </div>
      </main>
    </div>
  );
}

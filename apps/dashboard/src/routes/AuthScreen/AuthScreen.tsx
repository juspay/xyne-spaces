import { ReactElement, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import Cookies from 'js-cookie';
// import { AxiosError } from 'axios';
import { apiInstance } from '../../services/clients/apiClient';
import { useAuth } from '../../hooks/useAuth';
import { useOAuthProviders } from '../../hooks/useOAuthProviders';
import { ElectronEnrollmentSteps } from '../../components/Auth/ElectronEnrollmentSteps';
import GoogleLogo from '../../assets/icons/GoogleLogo';
import { MicrosoftLogo } from '../../assets/icons/MicrosoftLogo';
import { Loader2, Building2, ArrowRight } from 'lucide-react';
import { ShineBorder } from '../../components/ui/shine-border';
import { ThemeProvider } from '@juspay/blend-design-system';
import { reactNativeBridge } from '../../utils/reactNativeBridge';
import { usePlatform } from '../../hooks/usePlatform';
import { getPendingSdkSso, clearPendingSdkSso } from '../../utils/pendingSdkSso';
import { Button } from '@/components/ui/Button';

/**
 * AuthScreen - Mobile-Responsive Login Page with Modern Design
 *
 * Features:
 * - Fully responsive design following industry standards
 * - Mobile (< 1024px): Full-width login form with centered logo
 * - Desktop (>= 1024px): Two equal-width sections (50/50 split)
 * - Left section (desktop only): Branding, tagline, and features
 * - Right section: Login form with Google OAuth
 * - Background image with gradient overlay and fixed attachment
 * - Touch-friendly targets (min 44px height)
 * - Optimized text sizing for all screen sizes
 * - Uses Juspay Blend Design System
 * - Modern, minimalist design with Xyne branding
 * - Smooth transitions and hover states
 */
const AuthScreen = (): ReactElement | null => {
  const {
    isAuthenticated,
    isLoading,
    error,
    signInWithGoogle,
    clearError,
    selectWorkspace,
    createOrg,
    workspaces,
    isSelectingWorkspace,
    isCreatingOrg,
    isSubmittingCreateOrg,
    isLoggingInToWorkspace,
    user,
    userExistsButRemoved,
    signInWithMicrosoft,
    logout,
    signInWithEmail,
    enterpriseJoinTarget,
  } = useAuth();
  const navigate = useNavigate();
  const { data: providers, isPending: isProvidersPending } = useOAuthProviders();
  const [searchParams] = useSearchParams();
  const [isEnrollmentFlow, setIsEnrollmentFlow] = useState(false);
  const [orgName, setOrgName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [showCreateOrgForm, setShowCreateOrgForm] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isRequestingEnterpriseJoin, setIsRequestingEnterpriseJoin] = useState(false);
  const [enterpriseJoinRequestMessage, setEnterpriseJoinRequestMessage] = useState('');
  const [enterpriseJoinRequestError, setEnterpriseJoinRequestError] = useState('');
  // const [newEnterpriseWorkspaceName, setNewEnterpriseWorkspaceName] = useState('');
  // const [isCreatingEnterpriseWorkspace, setIsCreatingEnterpriseWorkspace] = useState(false);
  // const [createEnterpriseWorkspaceError, setCreateEnterpriseWorkspaceError] = useState('');
  const orgNameInputRef = useRef<HTMLInputElement>(null);
  const { isMobile } = usePlatform();
  const isOrganizationNameTakenError =
    error?.toLowerCase().includes('organization with name') ||
    error?.toLowerCase().includes('organization name already exists');
  const isOrganizationDomainConflictError = error
    ?.toLowerCase()
    .includes('organization already exists for');
  const isPublicEmailDomainError = error?.toLowerCase().includes('public email domains');
  const isNewOrgFlow =
    isCreatingOrg &&
    !userExistsButRemoved &&
    !isOrganizationDomainConflictError &&
    !isPublicEmailDomainError;
  const isOrgCreationDisabled = isNewOrgFlow && providers?.orgCreationEnabled === false;

  // Forgot password flow
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [fpEmail, setFpEmail] = useState('');
  const [fpCode, setFpCode] = useState('');
  const [fpNewPassword, setFpNewPassword] = useState('');
  const [fpConfirmPassword, setFpConfirmPassword] = useState('');
  const [fpStep, setFpStep] = useState<'email' | 'code' | 'success'>('email');
  const [fpError, setFpError] = useState('');
  const [fpMessage, setFpMessage] = useState('');
  const [fpLoading, setFpLoading] = useState(false);
  const fpSubmitLockRef = useRef(false);

  useEffect(() => {
    const param = searchParams.get('enrollment_success');
    const wasCompleted = localStorage.getItem('enrollment_completed') === 'true';

    if (param === 'true') {
      localStorage.setItem('enrollment_completed', 'true');
    }

    if (param === 'true' || wasCompleted) {
      setIsEnrollmentFlow(true);
    }
  }, [searchParams]);

  useEffect(() => {
    if (isAuthenticated) {
      localStorage.removeItem('enrollment_completed');
    }
  }, [isAuthenticated]);

  const location = useLocation();
  useEffect(() => {
    if (!reactNativeBridge.isAvailable()) {
      return;
    }
    const path = `${location.pathname}${location.search}${location.hash}`;
    reactNativeBridge.notifyRouteReady(path);
  }, [location]);

  // Redirect multi-workspace selection to the dedicated workspace hub
  useEffect(() => {
    if (isSelectingWorkspace && workspaces.length > 0 && !isAuthenticated) {
      void navigate('/workspaces', {
        replace: true,
        state: {
          workspaces,
          email: user?.email ?? '',
          name: user?.name ?? '',
          picture: user?.picture ?? '',
        },
      });
    }
  }, [isSelectingWorkspace, workspaces, isAuthenticated, user, navigate]);

  useEffect(() => {
    if (isMobile) return;
    const rafId = requestAnimationFrame(() => {
      orgNameInputRef.current?.focus();
    });
    return (): void => cancelAnimationFrame(rafId);
  }, [showCreateOrgForm, isCreatingOrg, isMobile]);

  useEffect(() => {
    if (!error) {
      return;
    }

    setShowForgotPassword(false);
  }, [error]);

  const handleGoogleSignIn = (): void => {
    clearError();
    signInWithGoogle();
  };

  const handleMicrosoftSignIn = (): void => {
    clearError();
    signInWithMicrosoft();
  };

  const handleSelectWorkspace = (workspaceId: string): void => {
    selectWorkspace(workspaceId);
  };

  const handleTryDifferentAccount = (): void => {
    logout();
    window.location.reload();
  };

  const handleCreateOrg = (e: React.FormEvent): void => {
    e.preventDefault();
    if (orgName.trim() && workspaceName.trim()) {
      createOrg(orgName.trim(), workspaceName.trim());
    }
  };

  const handleRequestEnterpriseJoin = async (
    workspaceId: string,
    workspaceName: string,
  ): Promise<void> => {
    setIsRequestingEnterpriseJoin(true);
    setEnterpriseJoinRequestMessage('');
    setEnterpriseJoinRequestError('');
    try {
      const response = await apiInstance.post<{
        joinRequest?: { isExisting?: boolean; status?: string };
      }>(`/join-requests/${workspaceId}`);
      const isExisting = response.data.joinRequest?.isExisting;
      const requestStatus = response.data.joinRequest?.status;
      setEnterpriseJoinRequestMessage(
        requestStatus === 'APPROVED'
          ? `Your request to join ${workspaceName} is approved. Continue to Enterprise login.`
          : isExisting
            ? `Your request to join ${workspaceName} is already pending.`
            : `Your request to join ${workspaceName} has been submitted.`,
      );
    } catch (err) {
      if (err instanceof Error && err.message) {
        setEnterpriseJoinRequestError(err.message);
      } else {
        setEnterpriseJoinRequestError('Failed to request enterprise access.');
      }
    } finally {
      setIsRequestingEnterpriseJoin(false);
    }
  };

  // const handleCreateEnterpriseWorkspace = async (): Promise<void> => {
  // if (!newEnterpriseWorkspaceName.trim()) return;
  // setIsCreatingEnterpriseWorkspace(true);
  // setCreateEnterpriseWorkspaceError('');
  // try {
  // const res = await apiInstance.post<{ user: { workspaceId: string; id: string } }>(
  // '/auth/create-workspace-pending',
  // {
  // workspaceName: newEnterpriseWorkspaceName.trim(),
  // },
  // );
  // const newWorkspaceId = res.data.user.workspaceId;
  // localStorage.setItem('user_id', res.data.user.id);
  // window.location.href = `/${newWorkspaceId}`;
  // } catch (err) {
  // if (err instanceof AxiosError) {
  // const msg = (err.response?.data as { message?: string } | undefined)?.message;
  // setCreateEnterpriseWorkspaceError(msg ?? 'Failed to create workspace.');
  // } else {
  // setCreateEnterpriseWorkspaceError('Failed to create workspace.');
  // }
  // } finally {
  // setIsCreatingEnterpriseWorkspace(false);
  // }
  // };

  const handleEmailSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    clearError();
    const invitationId =
      localStorage.getItem('pending_invitation_id')?.trim() ||
      searchParams.get('invitationId')?.trim() ||
      undefined;
    await signInWithEmail(email.trim(), password, invitationId);
  };

  const handleFpRequestCode = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (fpSubmitLockRef.current) {
      return;
    }

    fpSubmitLockRef.current = true;
    setFpError('');
    setFpMessage('');
    setFpLoading(true);
    try {
      await apiInstance.post(
        '/v2/auth/email/forgot-password',
        {
          email: fpEmail.trim(),
        },
        {
          timeout: 30000,
        },
      );
      setFpMessage('Code sent! Check your email.');
      setFpStep('code');
    } catch (err) {
      if (err instanceof Error && err.message) {
        setFpError(err.message);
      } else {
        setFpError('Failed to send code. Please try again.');
      }
    } finally {
      fpSubmitLockRef.current = false;
      setFpLoading(false);
    }
  };

  const handleFpResetPassword = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (fpSubmitLockRef.current) {
      return;
    }

    fpSubmitLockRef.current = true;
    setFpError('');
    const normalizedCode = fpCode.replace(/\D/g, '');
    if (!/^\d{6}$/.test(normalizedCode)) {
      setFpError('Enter a valid 6-digit code');
      fpSubmitLockRef.current = false;
      return;
    }
    if (fpNewPassword.length < 8) {
      setFpError('Password must be at least 8 characters');
      fpSubmitLockRef.current = false;
      return;
    }
    if (fpNewPassword !== fpConfirmPassword) {
      setFpError('Passwords do not match');
      fpSubmitLockRef.current = false;
      return;
    }
    setFpLoading(true);
    try {
      await apiInstance.post('/v2/auth/email/reset-password', {
        email: fpEmail.trim(),
        code: normalizedCode,
        newPassword: fpNewPassword,
      });
      setFpStep('success');
    } catch (err: unknown) {
      if (err instanceof Error && err.message) {
        setFpError(err.message);
      } else {
        setFpError('Failed to reset password. Please try again.');
      }
    } finally {
      fpSubmitLockRef.current = false;
      setFpLoading(false);
    }
  };

  // SDK SSO flow - back to the authorize page after login (before the workspace redirect)
  const pendingSdkSsoUserCode = getPendingSdkSso();
  if (isAuthenticated && pendingSdkSsoUserCode) {
    clearPendingSdkSso();
    return (
      <Navigate
        to={`/sdk-sso/authorize?user_code=${encodeURIComponent(pendingSdkSsoUserCode)}`}
        replace={true}
      />
    );
  }

  if (isAuthenticated) {
    const dest = user?.workspaceId ? `/${user.workspaceId}` : '/';
    return <Navigate to={dest} replace={true}></Navigate>;
  }

  const pendingInvitationId =
    localStorage.getItem('pending_invitation_id') ?? Cookies.get('pending_invitation_id');
  if (pendingInvitationId && (isSelectingWorkspace || isCreatingOrg)) {
    return (
      <Navigate
        to={`/invite?invitationId=${encodeURIComponent(pendingInvitationId)}&loginComplete=true`}
        replace={true}
      />
    );
  }

  // When the machine enters selectingWorkspace with workspaces, redirect to the
  // dedicated /workspaces screen. Return early so the old inline list never flashes.
  if (isSelectingWorkspace && workspaces.length > 0) {
    return null;
  }

  const googleSignInButton = (
    <div className='relative rounded-md overflow-hidden max-w-[280px]'>
      <Button
        size='lg'
        variant='outline'
        className='text-base w-full gap-3 inline-flex items-center justify-center whitespace-nowrap shrink-0'
        onClick={handleGoogleSignIn}
        disabled={isLoading}
        data-track-category='Auth'
        data-track-name='GoogleSignIn'
      >
        <>
          <GoogleLogo className='size-5' />
          Sign in with Google
        </>
      </Button>
      <ShineBorder shineColor={['hsl(var(--action-primary))']} />
    </div>
  );

  return (
    <ThemeProvider>
      <div className='h-dvh w-full overflow-y-auto bg-background'>
        <div
          className='min-h-full w-full grid grid-rows-[1fr_auto]'
          role='main'
          aria-label='Login form'
        >
          <div className='flex flex-col items-center justify-center p-4 sm:p-6 md:p-8 lg:p-12 py-8 sm:py-10 md:py-12'>
            <div className='w-full max-w-xl flex flex-col gap-8 backdrop-blur-xl'>
              {/* Welcome Header */}
              {isEnrollmentFlow ? (
                <div className='w-full'>
                  <ElectronEnrollmentSteps
                    currentStep={2}
                    enrollmentComponent={googleSignInButton}
                  />
                </div>
              ) : (
                <div className='text-center flex flex-col justify-center items-center gap-1.5 sm:gap-2 md:gap-3'>
                  <div className='mb-8'>
                    <img src='/svgs/xyne.svg' alt='Xyne Logo' />
                  </div>
                  <p className='text-lg lg:text-xl font-medium md:font-semibold text-foreground'>
                    {isLoading ? 'Signing you in...' : 'Collaboration platform for Humans and AI'}
                  </p>
                  <h2 className='text-base md:text-lg text-muted-foreground'>
                    Log in to Xyne Spaces
                  </h2>
                </div>
              )}

              {/* Error Message */}
              {error &&
                !(
                  isCreatingOrg &&
                  (isOrganizationDomainConflictError ||
                    isPublicEmailDomainError ||
                    isOrganizationNameTakenError)
                ) && (
                  <div
                    className='p-3 sm:p-4 bg-destructive/10 border border-destructive/30 rounded-lg max-h-24 overflow-y-auto'
                    role='alert'
                    aria-live='assertive'
                  >
                    <p className='text-sm sm:text-base text-destructive wrap-break-word'>{error}</p>
                  </div>
                )}

              {/* Workspace Selection */}
              {isSelectingWorkspace && (
                <div className='flex flex-col gap-6'>
                  <div className='text-center text-sm text-muted-foreground hover:text-foreground'>
                    <h3 className='text-lg font-semibold text-foreground'>Select Workspace</h3>
                    <p className='text-sm text-muted-foreground mt-1'>
                      Choose a workspace to continue
                    </p>
                  </div>

                  <div className='flex flex-col gap-3 max-h-64 overflow-y-auto'>
                    {workspaces.map(workspace => (
                      <button
                        key={workspace.id}
                        onClick={() => handleSelectWorkspace(workspace.id)}
                        className='flex items-center gap-3 p-4 border border-border rounded-lg hover:border-blue-500 hover:bg-accent transition-all text-left'
                        data-track-category='Auth'
                        data-track-name='SelectWorkspace'
                        data-track-metadata={JSON.stringify({ workspaceId: workspace.id })}
                      >
                        <div className='w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center'>
                          <Building2 className='w-5 h-5 text-blue-600' />
                        </div>
                        <div className='flex-1'>
                          <p className='font-medium text-foreground'>{workspace.name}</p>
                          <p className='text-xs text-muted-foreground capitalize'>
                            {workspace.role}
                          </p>
                        </div>
                        <ArrowRight className='w-5 h-5 text-slate-400' />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* User was removed from all workspaces - cannot create org */}
              {isCreatingOrg && userExistsButRemoved && (
                <div className='flex flex-col gap-4'>
                  <div className='p-4 bg-warning/10 border border-warning/40 rounded-lg text-center'>
                    <h3 className='text-base font-semibold text-warning mb-2'>
                      No Workspace Access
                    </h3>
                    <p className='text-sm text-warning'>
                      Your account exists but you don&apos;t have access to any workspaces.
                    </p>
                    <p className='text-sm text-warning mt-2'>
                      Please check with your <span className='font-medium'>Organization Admin</span>{' '}
                      to get access to a workspace.
                    </p>
                  </div>

                  <Button
                    variant='ghost'
                    size='inline'
                    type='button'
                    onClick={handleTryDifferentAccount}
                    className='text-center text-sm text-muted-foreground hover:text-foreground'
                    data-track-category='Auth'
                    data-track-name='TryDifferentAccount'
                  >
                    Try with a different account
                  </Button>
                </div>
              )}

              {isNewOrgFlow && isProvidersPending && (
                <div role='status' aria-label='Loading' className='flex justify-center py-6'>
                  <Loader2 className='h-5 w-5 animate-spin text-muted-foreground' />
                </div>
              )}

              {isOrgCreationDisabled && (
                <div className='flex flex-col gap-4'>
                  <div className='p-4 bg-warning/10 border border-warning/40 rounded-lg text-center'>
                    <h3 className='text-base font-semibold text-warning mb-2'>
                      You don&apos;t have access to Xyne Spaces yet
                    </h3>
                    <p className='text-sm text-warning'>Ask your admin for an invite.</p>
                  </div>

                  <Button
                    variant='ghost'
                    size='inline'
                    type='button'
                    onClick={handleTryDifferentAccount}
                    className='text-center text-sm text-muted-foreground hover:text-foreground'
                    data-track-category='Auth'
                    data-track-name='TryDifferentAccount'
                    data-track-metadata={JSON.stringify({ reason: 'org_creation_disabled' })}
                  >
                    Try with a different account
                  </Button>
                </div>
              )}

              {isCreatingOrg && isOrganizationDomainConflictError && (
                <div className='flex flex-col gap-4'>
                  <div className='p-4 bg-warning/10 border border-warning/40 rounded-lg text-center'>
                    <h3 className='text-base font-semibold text-warning mb-2'>
                      Organization Already Exists
                    </h3>
                    <p className='text-sm text-warning'>{error}</p>
                  </div>

                  {enterpriseJoinRequestMessage ? (
                    <div className='rounded-lg border border-status-success/30 bg-status-success/10 p-3 text-center text-sm text-status-success'>
                      {enterpriseJoinRequestMessage}
                    </div>
                  ) : null}

                  {enterpriseJoinRequestError ? (
                    <div className='rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-center text-sm text-destructive'>
                      {enterpriseJoinRequestError}
                    </div>
                  ) : null}

                  {enterpriseJoinTarget?.workspaces?.length ? (
                    <div className='flex flex-col gap-2'>
                      <p className='text-sm font-medium text-foreground'>
                        Request access to a workspace in {enterpriseJoinTarget.orgName}:
                      </p>
                      <div className='flex flex-col gap-2 max-h-48 overflow-y-auto'>
                        {enterpriseJoinTarget.workspaces.map(ws => (
                          <div
                            key={ws.id}
                            className='flex items-center justify-between gap-3 p-3 border border-border rounded-lg'
                          >
                            <div className='flex items-center gap-2'>
                              <Building2 className='w-4 h-4 text-muted-foreground' />
                              <span className='text-sm font-medium text-foreground'>{ws.name}</span>
                            </div>
                            <Button
                              variant='secondary'
                              size='sm'
                              type='button'
                              onClick={() => {
                                void handleRequestEnterpriseJoin(ws.id, ws.name);
                              }}
                              disabled={
                                isRequestingEnterpriseJoin || Boolean(enterpriseJoinRequestMessage)
                              }
                              className='text-xs bg-black text-white hover:bg-neutral-800'
                              data-track-category='Auth'
                              data-track-name='RequestEnterpriseWorkspaceAccess'
                              data-track-metadata={JSON.stringify({ workspaceId: ws.id })}
                            >
                              {isRequestingEnterpriseJoin ? '...' : 'Request to join'}
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {/*
                  <div className='border-t border-border pt-4'>
                    <p className='text-sm font-medium text-foreground mb-2'>
                      Or create a new workspace in{' '}
                      {enterpriseJoinTarget?.orgName ?? 'your organization'}:
                    </p>
                    {createEnterpriseWorkspaceError ? (
                      <div className='mb-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2 text-center text-xs text-destructive'>
                        {createEnterpriseWorkspaceError}
                      </div>
                    ) : null}
                    <div className='flex gap-2'>
                      <input
                        type='text'
                        value={newEnterpriseWorkspaceName}
                        onChange={e => setNewEnterpriseWorkspaceName(e.target.value)}
                        placeholder='Workspace name'
                        className='flex-1 px-3 py-2 border border-border rounded-lg focus:outline-hidden focus:ring-2 focus:ring-blue-500 bg-background text-foreground text-sm'
                        data-track-category='Auth'
                        data-track-name='NewEnterpriseWorkspaceNameInput'
                      />
                      <button
                        type='button'
                        onClick={() => {
                          void handleCreateEnterpriseWorkspace();
                        }}
                        disabled={
                          isCreatingEnterpriseWorkspace || !newEnterpriseWorkspaceName.trim()
                        }
                        className='px-4 py-2 bg-black text-white text-sm font-medium rounded-lg hover:bg-neutral-800 disabled:opacity-50 disabled:cursor-not-allowed'
                        data-track-category='Auth'
                        data-track-name='CreateEnterpriseWorkspace'
                      >
                        {isCreatingEnterpriseWorkspace ? 'Creating...' : 'Create'}
                      </button>
                    </div>
                  </div>
                  */}

                  <Button
                    variant='ghost'
                    size='inline'
                    type='button'
                    onClick={handleTryDifferentAccount}
                    className='text-center text-sm text-muted-foreground hover:text-foreground'
                    data-track-category='Auth'
                    data-track-name='TryDifferentAccount'
                  >
                    Try with a different account
                  </Button>
                </div>
              )}

              {/* Public Email Domain Blocked */}
              {isCreatingOrg && isPublicEmailDomainError && (
                <div className='flex flex-col gap-4'>
                  <div className='p-4 bg-destructive/10 border border-destructive/30 rounded-lg text-center'>
                    <h3 className='text-base font-semibold text-destructive mb-2'>
                      Workspace Unavailable
                    </h3>
                    <p className='text-sm text-destructive'>{error}</p>
                  </div>

                  <Button
                    variant='ghost'
                    size='inline'
                    type='button'
                    onClick={handleTryDifferentAccount}
                    className='text-center text-sm text-muted-foreground hover:text-foreground'
                    data-track-category='Auth'
                    data-track-name='TryDifferentAccount'
                  >
                    Try with a work email
                  </Button>
                </div>
              )}

              {/* Create Organization Form - only for new users */}
              {((isCreatingOrg &&
                !userExistsButRemoved &&
                !isOrganizationDomainConflictError &&
                !isPublicEmailDomainError &&
                !isProvidersPending &&
                !isOrgCreationDisabled) ||
                showCreateOrgForm) && (
                <form onSubmit={handleCreateOrg} className='flex flex-col gap-4'>
                  <div className='text-center text-sm text-muted-foreground hover:text-foreground'>
                    <h3 className='text-lg font-semibold text-foreground'>Create Organization</h3>
                    <p className='text-sm text-muted-foreground mt-1'>Set up your new workspace</p>
                  </div>

                  {/* Duplicate Name Error Alert */}
                  {isOrganizationNameTakenError && (
                    <div className='p-3 bg-warning/10 border border-warning/40 rounded-lg'>
                      <p className='text-sm text-warning'>
                        <span className='font-medium'>Organization name taken.</span> Please choose
                        a different name.
                      </p>
                    </div>
                  )}

                  <div className='flex flex-col gap-3'>
                    <div>
                      <label
                        htmlFor='orgName'
                        className='text-sm font-medium text-foreground mb-1 block'
                      >
                        Organization Name
                      </label>
                      <input
                        id='orgName'
                        type='text'
                        value={orgName}
                        ref={orgNameInputRef}
                        onChange={e => {
                          setOrgName(e.target.value);
                          if (isOrganizationNameTakenError) {
                            clearError();
                          }
                        }}
                        placeholder='Juspay Inc'
                        className={`w-full px-3 py-2 border rounded-lg focus:outline-hidden focus:ring-2 bg-background text-foreground ${
                          isOrganizationNameTakenError
                            ? 'border-amber-400 focus:ring-amber-500'
                            : 'border-border focus:ring-blue-500'
                        }`}
                        required
                        data-track-category='Auth'
                        data-track-name='OrgNameInput'
                      />
                      {isOrganizationNameTakenError && (
                        <p className='text-xs text-amber-600 mt-1'>
                          Try adding your team name or a unique identifier
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor='workspaceName'
                        className='text-sm font-medium text-foreground mb-1 block'
                      >
                        Workspace Name
                      </label>
                      <input
                        id='workspaceName'
                        type='text'
                        value={workspaceName}
                        onChange={e => setWorkspaceName(e.target.value)}
                        placeholder='Engineering'
                        className='w-full px-3 py-2 border border-border rounded-lg focus:outline-hidden focus:ring-2 focus:ring-blue-500 bg-background text-foreground'
                        required
                        data-track-category='Auth'
                        data-track-name='WorkspaceNameInput'
                      />
                    </div>
                  </div>

                  <Button
                    size='xl'
                    variant='secondary'
                    type='submit'
                    disabled={isSubmittingCreateOrg || !orgName.trim() || !workspaceName.trim()}
                    className='w-full rounded-lg bg-black text-white hover:bg-neutral-800'
                    data-track-category='Auth'
                    data-track-name='CreateOrganization'
                  >
                    {isSubmittingCreateOrg ? 'Creating...' : 'Create Organization'}
                  </Button>

                  {workspaces.length > 0 && (
                    <Button
                      variant='ghost'
                      size='inline'
                      type='button'
                      onClick={() => setShowCreateOrgForm(false)}
                      data-track-category='Auth'
                      data-track-name='BackToWorkspaceSelection'
                    >
                      Back to workspace selection
                    </Button>
                  )}
                </form>
              )}

              {/* Login Section */}
              {!isLoggingInToWorkspace &&
              !isSelectingWorkspace &&
              !isCreatingOrg &&
              !showCreateOrgForm
                ? !isEnrollmentFlow && (
                    <div className='flex flex-col gap-3 items-center'>
                      {/* Google Sign In Button */}
                      <div className='w-full max-w-[280px] md:max-w-[320px]'>
                        <Button
                          variant='secondary'
                          size='xl'
                          disabled={isLoading}
                          onClick={handleGoogleSignIn}
                          className="overflow-hidden whitespace-normal opacity-100 flex items-center justify-center gap-4 w-full relative bg-[#2F2F2F] text-white border border-white/10 rounded-[10px] [&_svg:not([class*='size-'])]:size-auto focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                          data-track-category='Auth'
                          data-track-name='GoogleSignIn'
                        >
                          <span
                            data-button-left-slot='true'
                            className='flex items-center justify-center'
                          >
                            <GoogleLogo className='size-5' />
                          </span>
                          <span className='text-sm font-semibold text-center text-white'>
                            Sign in with Google
                          </span>
                        </Button>
                      </div>
                      {/* Microsoft Sign In Button */}
                      {providers?.microsoft && (
                        <div className='w-full max-w-[280px] md:max-w-[320px]'>
                          <Button
                            variant='secondary'
                            size='xl'
                            disabled={isLoading}
                            onClick={handleMicrosoftSignIn}
                            className="overflow-hidden whitespace-normal opacity-100 flex items-center justify-center gap-4 w-full relative bg-[#2F2F2F] text-white border border-white/10 rounded-[10px] [&_svg:not([class*='size-'])]:size-auto focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                            data-track-category='Auth'
                            data-track-name='MicrosoftSignIn'
                          >
                            <span
                              data-button-left-slot='true'
                              className='flex items-center justify-center'
                            >
                              <MicrosoftLogo />
                            </span>
                            <span className='text-sm font-semibold text-center text-white'>
                              Sign in with Microsoft
                            </span>
                          </Button>
                        </div>
                      )}

                      {/* Divider */}
                      <div className='w-full max-w-[280px] md:max-w-[320px] flex items-center gap-3 my-1'>
                        <div className='flex-1 h-px bg-border' />
                        <span className='text-xs text-muted-foreground'>or</span>
                        <div className='flex-1 h-px bg-border' />
                      </div>

                      {/* Email Sign In / Forgot Password Flow */}
                      {showForgotPassword ? (
                        <div className='w-full max-w-[280px] md:max-w-[320px] flex flex-col gap-3'>
                          {fpStep === 'email' && (
                            <form
                              onSubmit={e => {
                                void handleFpRequestCode(e);
                              }}
                              className='flex flex-col gap-3'
                            >
                              <p className='text-sm font-medium text-foreground'>Reset Password</p>
                              <p className='text-xs text-muted-foreground'>
                                Enter your email to receive a reset code.
                              </p>
                              <input
                                type='email'
                                value={fpEmail}
                                onChange={e => setFpEmail(e.target.value)}
                                placeholder='Email address'
                                required
                                autoComplete='email'
                                className='w-full px-3 py-2 border border-border rounded-lg focus:outline-hidden focus:ring-2 focus:ring-blue-500 bg-background text-foreground text-sm'
                                data-track-category='Auth'
                                data-track-name='ForgotPasswordEmailInput'
                              />
                              {fpError && <p className='text-xs text-red-600'>{fpError}</p>}
                              {fpMessage && <p className='text-xs text-green-600'>{fpMessage}</p>}
                              <Button
                                size='xl'
                                variant='secondary'
                                type='submit'
                                disabled={fpLoading}
                                className='w-full rounded-lg bg-foreground text-background hover:bg-foreground/90 text-sm font-medium'
                                data-track-category='Auth'
                                data-track-name='SendResetCode'
                              >
                                {fpLoading ? 'Sending...' : 'Send Code'}
                              </Button>
                            </form>
                          )}

                          {fpStep === 'code' && (
                            <form
                              onSubmit={e => {
                                void handleFpResetPassword(e);
                              }}
                              className='flex flex-col gap-3'
                            >
                              <p className='text-sm font-medium text-foreground'>Enter Code</p>
                              <p className='text-xs text-muted-foreground'>
                                We sent a 6-digit code to {fpEmail}
                              </p>
                              <input
                                type='text'
                                value={fpCode}
                                onChange={e =>
                                  setFpCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                                }
                                placeholder='6-digit code'
                                maxLength={6}
                                pattern='[0-9]{6}'
                                inputMode='numeric'
                                autoComplete='one-time-code'
                                required
                                className='w-full px-3 py-2 border border-border rounded-lg focus:outline-hidden focus:ring-2 focus:ring-blue-500 bg-background text-foreground text-sm tracking-widest text-center'
                                data-track-category='Auth'
                                data-track-name='ResetCodeInput'
                              />
                              <input
                                type='password'
                                value={fpNewPassword}
                                onChange={e => setFpNewPassword(e.target.value)}
                                placeholder='New password (min 8 chars)'
                                required
                                autoComplete='new-password'
                                className='w-full px-3 py-2 border border-border rounded-lg focus:outline-hidden focus:ring-2 focus:ring-blue-500 bg-background text-foreground text-sm'
                                data-track-category='Auth'
                                data-track-name='ResetNewPasswordInput'
                              />
                              <input
                                type='password'
                                value={fpConfirmPassword}
                                onChange={e => setFpConfirmPassword(e.target.value)}
                                placeholder='Confirm new password'
                                required
                                autoComplete='new-password'
                                className='w-full px-3 py-2 border border-border rounded-lg focus:outline-hidden focus:ring-2 focus:ring-blue-500 bg-background text-foreground text-sm'
                                data-track-category='Auth'
                                data-track-name='ResetConfirmPasswordInput'
                              />
                              {fpError && <p className='text-xs text-red-600'>{fpError}</p>}
                              <Button
                                size='xl'
                                variant='secondary'
                                type='submit'
                                disabled={fpLoading}
                                className='w-full rounded-lg bg-foreground text-background hover:bg-foreground/90 text-sm font-medium'
                                data-track-category='Auth'
                                data-track-name='ResetPassword'
                              >
                                {fpLoading ? 'Resetting...' : 'Reset Password'}
                              </Button>
                            </form>
                          )}

                          {fpStep === 'success' && (
                            <div className='flex flex-col gap-3 text-center'>
                              <p className='text-sm font-medium text-green-600'>
                                Password reset successful!
                              </p>
                              <p className='text-xs text-muted-foreground'>
                                You can now sign in with your new password.
                              </p>
                            </div>
                          )}

                          <Button
                            variant='ghost'
                            size='inline'
                            type='button'
                            onClick={() => {
                              setShowForgotPassword(false);
                              setFpStep('email');
                              setFpEmail('');
                              setFpCode('');
                              setFpNewPassword('');
                              setFpConfirmPassword('');
                              setFpError('');
                              setFpMessage('');
                            }}
                            className='text-xs text-center'
                            data-track-category='Auth'
                            data-track-name='BackToSignIn'
                          >
                            Back to sign in
                          </Button>
                        </div>
                      ) : (
                        <form
                          onSubmit={(e): void => {
                            void handleEmailSubmit(e);
                          }}
                          className='w-full max-w-[280px] md:max-w-[320px] flex flex-col gap-3'
                        >
                          <input
                            type='email'
                            value={email}
                            onChange={e => setEmail(e.target.value)}
                            placeholder='Email address'
                            required
                            name='email'
                            autoComplete='username'
                            className='w-full px-3 py-2 border border-border rounded-lg focus:outline-hidden focus:ring-2 focus:ring-blue-500 bg-background text-foreground text-sm'
                            data-track-category='Auth'
                            data-track-name='EmailInput'
                          />
                          <input
                            type='password'
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            placeholder='Password'
                            required
                            name='password'
                            autoComplete='current-password'
                            className='w-full px-3 py-2 border border-border rounded-lg focus:outline-hidden focus:ring-2 focus:ring-blue-500 bg-background text-foreground text-sm'
                            data-track-category='Auth'
                            data-track-name='PasswordInput'
                          />
                          <Button
                            variant='ghost'
                            size='inline'
                            type='button'
                            onClick={() => {
                              clearError();
                              setShowForgotPassword(true);
                            }}
                            className='text-xs text-right self-end text-muted-foreground hover:text-foreground'
                            data-track-category='Auth'
                            data-track-name='ForgotPassword'
                          >
                            Forgot password?
                          </Button>
                          <Button
                            size='xl'
                            variant='secondary'
                            type='submit'
                            disabled={isLoading}
                            className='w-full rounded-lg bg-foreground text-background hover:bg-foreground/90 text-sm font-medium'
                            data-track-category='Auth'
                            data-track-name='EmailSignInSubmit'
                          >
                            {isLoading ? 'Please wait...' : 'Sign In'}
                          </Button>
                          <p className='text-xs text-muted-foreground text-center'>
                            By signing in you are agreeing to the{' '}
                            <Link
                              to='/terms'
                              className='underline underline-offset-2 hover:text-foreground'
                              data-track-category='Auth'
                              data-track-name='TermsOfServiceLink'
                            >
                              Terms of Service
                            </Link>{' '}
                            and{' '}
                            <Link
                              to='/privacy'
                              className='underline underline-offset-2 hover:text-foreground'
                              data-track-category='Auth'
                              data-track-name='PrivacyPolicyLink'
                            >
                              Privacy Policy
                            </Link>
                            .
                          </p>
                        </form>
                      )}
                    </div>
                  )
                : /* Loading State */
                  (isLoading || isLoggingInToWorkspace) && (
                    <div
                      className='flex flex-col items-center justify-center py-10 sm:py-12 md:py-16 space-y-5 sm:space-y-6'
                      role='status'
                      aria-live='polite'
                    >
                      <div className='relative' aria-hidden='true'>
                        <Loader2
                          className='h-12 w-12 sm:h-14 sm:w-14 animate-spin text-blue-600'
                          aria-hidden='true'
                        />
                        <div className='absolute inset-0 rounded-full bg-blue-600/20 animate-ping'></div>
                      </div>
                      <div className='text-center space-y-2'>
                        <p className='text-lg sm:text-xl font-semibold text-foreground'>
                          {isLoggingInToWorkspace
                            ? 'Logging into workspace...'
                            : 'Signing you in...'}
                        </p>
                        <p className='text-sm sm:text-base text-muted-foreground'>
                          Please wait while we authenticate your account
                        </p>
                      </div>
                    </div>
                  )}
            </div>
          </div>

          {/* Copyright */}
          <div className='py-4 text-center'>
            <p className='text-xs sm:text-sm text-muted-foreground'>
              &copy; {new Date().getFullYear()} Xyne Spaces. All rights reserved.
            </p>
          </div>
        </div>
      </div>
    </ThemeProvider>
  );
};

export default AuthScreen;

import { ReactElement, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Cookies from 'js-cookie';
import { ArrowRight } from '@xyne/icons';
import { ChevronDown, ChevronRight, ChevronUp, Folder, Loader2, UserRound } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import { markJustOnboarded } from '../../components/Assistant/newUser';
import { useChannelByName } from '../../hooks/useChannels';
import { authActor } from '../../machines/authMachine';
import { saveQuestionnaireResponse } from '../../services/userProfile/userProfileService';
import { clearOrgCreator, getCreatedOrgName } from '../../utils/onboardingOrgCreator';
import type { LocalHarnessInstallation } from '../../types/electron';
import { AppLoaderMark } from '../../components/AppLoader/AppLoaderMark';
import {
  LocalHarnessStepPanel,
  LocalHarnessStepPreview,
  machineLabel,
  platformNoun,
  type HarnessProvider,
} from './LocalHarnessStep';
import { InviteContactsStepPanel, InviteContactsPreview } from './InviteContactsStep';
import { getUserContacts } from '../../services/clients/userContactsApi';
import type { UserContact, UserContactsProvider } from '../../services/clients/userContactsApi';

type StepKey = 'company' | 'invite' | 'harness';

type ContactsStepState =
  | { status: 'loading' }
  | { status: 'skipped' }
  | { status: 'ready'; contacts: UserContact[]; provider: UserContactsProvider };

const TEAM_SIZE_OPTIONS = ['0-10', '11-100', '100-1000', '1000+'] as const;
type TeamSize = (typeof TEAM_SIZE_OPTIONS)[number];

interface OnboardingDraft {
  companySize?: TeamSize | '';
}

const getDraftStorageKey = (email?: string): string => `onboarding_draft_${email || 'anon'}`;

const getInitialStepIndex = (): number => {
  try {
    const match = window.location.hash.match(/^#(\d+)$/);
    if (!match || !match[1]) return 0;
    const parsed = Number.parseInt(match[1], 10);
    return Number.isNaN(parsed) || parsed < 1 ? 0 : parsed - 1;
  } catch {
    return 0;
  }
};

const QuestionnaireScreen = (): ReactElement | null => {
  const navigate = useNavigate();
  const { user } = useAuth();

  const generalChannel = useChannelByName('general');

  const [currentStep, setCurrentStep] = useState(getInitialStepIndex);
  const [isCompleting, setIsCompleting] = useState(false);
  const currentStepRef = useRef(0);
  currentStepRef.current = currentStep;

  const createdOrgName = getCreatedOrgName(user?.email);
  const hasCompanyStep = createdOrgName !== null;
  // Steps fetched async (invite, harness) slot in after this index; skip them once the user is past it
  const lastFixedStepIndexRef = useRef(0);
  const [companySize, setCompanySize] = useState<TeamSize | ''>('');
  const draftStorageKey = getDraftStorageKey(user?.email);
  const loadedDraftKeyRef = useRef<string | null>(null);

  const [harnesses, setHarnesses] = useState<LocalHarnessInstallation[]>([]);
  const [harnessDevice, setHarnessDevice] = useState({ name: 'This machine', platform: '' });
  const [selectedHarness, setSelectedHarness] = useState<HarnessProvider | null>(null);
  const [connectedHarness, setConnectedHarness] = useState<HarnessProvider | null>(null);
  const [contactsState, setContactsState] = useState<ContactsStepState>({ status: 'loading' });
  const [invitedContactEmails, setInvitedContactEmails] = useState<Set<string>>(new Set());
  // In the browser there is nothing to detect; in Electron the harness step may still be
  // appended after the last fixed step, so don't finish onboarding until detection settles.
  const [isDetectingHarness, setIsDetectingHarness] = useState(
    () => !!window.electronAPI?.localHarness,
  );

  const steps: StepKey[] = [
    ...(hasCompanyStep ? (['company'] as StepKey[]) : []),
    ...(contactsState.status === 'ready' ? (['invite'] as StepKey[]) : []),
    ...(harnesses.length > 0 ? (['harness'] as StepKey[]) : []),
  ];
  const clampedStep = Math.min(currentStep, steps.length - 1);
  const step: StepKey | undefined = steps[clampedStep];

  useEffect(() => {
    if (loadedDraftKeyRef.current === draftStorageKey) return;
    loadedDraftKeyRef.current = draftStorageKey;
    try {
      const raw = localStorage.getItem(draftStorageKey);
      if (!raw) return;
      const draft = JSON.parse(raw) as OnboardingDraft;
      if (draft.companySize && (TEAM_SIZE_OPTIONS as readonly string[]).includes(draft.companySize))
        setCompanySize(draft.companySize);
    } catch {
      // Ignore corrupted drafts
    }
  }, [draftStorageKey]);

  useEffect(() => {
    if (loadedDraftKeyRef.current !== draftStorageKey) return;
    try {
      const draft: OnboardingDraft = {
        companySize,
      };
      localStorage.setItem(draftStorageKey, JSON.stringify(draft));
    } catch {
      // Storage may be unavailable (e.g. private mode); persistence is best-effort
    }
  }, [draftStorageKey, companySize]);

  useEffect(() => {
    const hash = `#${clampedStep + 1}`;
    if (window.location.hash !== hash) {
      window.history.replaceState(null, '', hash);
    }
  }, [clampedStep]);

  useEffect(() => {
    const isNewUserCookie = Cookies.get('is_new_user');
    if (!isNewUserCookie) {
      void navigate('/');
    }
  }, [navigate]);

  useEffect(() => {
    const api = window.electronAPI?.localHarness;
    if (!api) return;
    let cancelled = false;
    void Promise.all([api.detect(), api.getStatus()])
      .then(([found, status]) => {
        if (cancelled || currentStepRef.current > lastFixedStepIndexRef.current) return;
        setHarnesses(found.filter(install => install.authenticated));
        setHarnessDevice({ name: machineLabel(status.deviceName), platform: status.platform });
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setIsDetectingHarness(false);
      });
    return (): void => {
      cancelled = true;
    };
  }, []);

  /**
   * Prefetch the user's contacts on mount so the invite step is ready by the time
   * the user gets past the company step.
   */
  useEffect(() => {
    let cancelled = false;
    void getUserContacts()
      .then(result => {
        if (cancelled) return;
        if (
          result.connected &&
          result.provider &&
          result.contacts.length > 0 &&
          currentStepRef.current <= lastFixedStepIndexRef.current
        ) {
          setContactsState({
            status: 'ready',
            contacts: result.contacts,
            provider: result.provider,
          });
        } else {
          setContactsState({ status: 'skipped' });
        }
      })
      .catch(() => {
        if (!cancelled) setContactsState({ status: 'skipped' });
      });
    return (): void => {
      cancelled = true;
    };
  }, []);

  const handleComplete = async (): Promise<void> => {
    if (isCompleting) return;
    setIsCompleting(true);

    try {
      await saveQuestionnaireResponse({
        questionnaireType: 'onboarding',
        payload: {
          ...(createdOrgName?.trim()
            ? {
                company_name: {
                  question: 'Company name',
                  answer: createdOrgName.trim(),
                },
              }
            : {}),
          ...(hasCompanyStep && companySize
            ? {
                company_size: {
                  question: 'Company size',
                  answer: companySize,
                },
              }
            : {}),
        },
      });
    } catch {
      // Non-blocking: profile upsert failure shouldn't trap the user on the questionnaire
    }

    try {
      localStorage.removeItem(draftStorageKey);
    } catch {
      // Best-effort cleanup
    }
    clearOrgCreator(user?.email);

    if (user?.id) markJustOnboarded(user.id);
    authActor.send({ type: 'COMPLETE_ONBOARDING' });

    const workspaceId = user?.workspaceId;
    if (workspaceId) {
      const landing = generalChannel?.id ? `/chat/dir/${generalChannel.id}` : '/chat/dir';
      void navigate(`/${workspaceId}${landing}`);
    }
  };

  // While contacts are loading or Electron is still detecting harnesses, the current last step may
  // not really be last (invite/harness can still be appended), so hold off completing onboarding.
  const isWaitingForSteps =
    (contactsState.status === 'loading' || isDetectingHarness) && clampedStep >= steps.length - 1;

  const canAdvance = (): boolean => {
    if (isWaitingForSteps) return false;
    if (step === 'company') return companySize !== '';
    return true;
  };

  const handleNext = (): void => {
    if (!canAdvance()) return;
    if (clampedStep < steps.length - 1) {
      setCurrentStep(clampedStep + 1);
      return;
    }
    void handleComplete();
  };

  const hasNoSteps =
    steps.length === 0 && contactsState.status !== 'loading' && !isDetectingHarness;

  useEffect(() => {
    if (hasNoSteps) void handleComplete();
  }, [hasNoSteps]); // eslint-disable-line react-hooks/exhaustive-deps

  if (steps.length === 0) {
    return (
      <div
        className='h-dvh w-full flex items-center justify-center'
        style={{ background: 'var(--root-bg)' }}
      >
        <AppLoaderMark size='lg' />
      </div>
    );
  }

  return (
    <div className='h-dvh w-full bg-white grid grid-cols-1 md:grid-cols-2 overflow-hidden'>
      {/* Left panel */}
      <div className='relative flex flex-col px-6 py-8 md:p-0 overflow-y-auto overflow-x-hidden'>
        <img
          src='/svgs/xyne.svg'
          alt='Xyne'
          className='h-7 w-auto self-start md:absolute md:left-12 lg:left-16 md:top-[34px] md:h-[30px]'
        />

        {step === 'company' && (
          <div className='flex-1 flex flex-col justify-center max-w-[520px] w-full md:absolute md:left-12 lg:left-[100px] md:top-[276px] md:bottom-[38px] md:w-[calc(100%-96px)] lg:w-[calc(100%-200px)] md:max-w-[776px] md:justify-start'>
            <h1 className='text-[28px] leading-[34px] font-bold text-[#242936]'>
              Tell us about your company
            </h1>
            <p className='mt-2 text-[14px] leading-[22px] text-[#777B85]'>
              This helps us set up your Xyne workspace for your team.
            </p>

            <div className='mt-[28px] h-px w-full bg-[#ECEFF3]' />

            <div className='mt-[54px]'>
              <p className='text-[14px] leading-[20px] font-semibold text-[#272B35]'>
                Company size
              </p>
              <div
                className='mt-[12px] grid grid-cols-2 gap-3'
                role='radiogroup'
                aria-label='Company size'
              >
                {TEAM_SIZE_OPTIONS.map(size => {
                  const isSelected = companySize === size;
                  return (
                    <button
                      key={size}
                      type='button'
                      role='radio'
                      aria-checked={isSelected}
                      onClick={() => setCompanySize(size)}
                      className={`h-[44px] rounded-[9px] border px-[13px] text-left text-[14px] font-medium transition-colors ${
                        isSelected
                          ? 'border-[#FF6868] bg-[#FFF1F1] text-[#242936]'
                          : 'border-[#DDE3EC] bg-white text-[#777B85] hover:border-[#C8D0DC] hover:bg-[#F8FAFC]'
                      }`}
                      data-track-category='Questionnaire'
                      data-track-name='CompanySizeSelect'
                      data-track-metadata={JSON.stringify({ size })}
                    >
                      {size}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className='mt-auto mb-4 md:mb-0 flex items-center gap-5'>
              <button
                type='button'
                onClick={handleNext}
                disabled={!canAdvance() || isCompleting}
                className='inline-flex h-[48px] items-center gap-2.5 px-5 bg-[#FF6868] text-white text-[15px] font-semibold rounded-[10px] hover:bg-[#FF5A5A] disabled:bg-[#B9B9B9] disabled:opacity-100 disabled:cursor-not-allowed transition-colors'
                data-track-category='Questionnaire'
                data-track-name='Step2Next'
              >
                {isCompleting ? 'Entering...' : 'Next'}
                {isWaitingForSteps || isCompleting ? (
                  <Loader2 className='w-4 h-4 animate-spin' />
                ) : (
                  <ArrowRight className='w-4 h-4' />
                )}
              </button>
            </div>
          </div>
        )}

        {step === 'invite' && contactsState.status === 'ready' && (
          <InviteContactsStepPanel
            contacts={contactsState.contacts}
            provider={contactsState.provider}
            workspaceId={user?.workspaceId || ''}
            invitedEmails={invitedContactEmails}
            onInvited={emails =>
              setInvitedContactEmails(previous => {
                const next = new Set(previous);
                for (const email of emails) {
                  next.add(email);
                }
                return next;
              })
            }
            onBack={clampedStep > 0 ? (): void => setCurrentStep(currentStep - 1) : undefined}
            onNext={handleNext}
          />
        )}

        {step === 'harness' && (
          <LocalHarnessStepPanel
            installations={harnesses}
            noun={platformNoun(harnessDevice.platform)}
            selected={selectedHarness}
            onSelect={setSelectedHarness}
            connected={connectedHarness}
            onConnected={setConnectedHarness}
            onBack={clampedStep > 0 ? (): void => setCurrentStep(currentStep - 1) : undefined}
            onNext={handleNext}
          />
        )}
      </div>

      {/* Right panel */}
      <div className='hidden md:flex items-center justify-center bg-[#F8F9FB] border-l border-[#ECEFF3]'>
        {step === 'company' && (
          <div className='relative h-full w-full overflow-hidden bg-[#F8F9FB]'>
            <div className='absolute left-0 right-0 top-[164px] h-[calc(100%-164px)] bg-[#F5F8FC]' />
            <div className='absolute left-[16.5%] right-0 top-[164px] z-3 h-[18px] border-t border-[#DDE5F0] bg-white' />
            <div className='absolute bottom-0 left-[calc(16.5%+416px)] right-0 top-[182px] z-4 rounded-tl-[42px] border-l border-t border-[#DDE5F0] bg-white' />

            <div className='absolute left-[11%] top-[164px] z-10 flex h-[84px] w-[468px] max-w-[68%] -translate-y-1/2 items-center rounded-[16px] border border-[#DDE3EC] bg-white px-[22px] shadow-[0_16px_34px_rgba(25,35,55,0.16)]'>
              <span className='max-w-[350px] truncate text-[22px] leading-none font-bold text-[#172032]'>
                {createdOrgName?.trim() || 'Company name'}
              </span>
              <span className='ml-4 flex flex-col items-center justify-center gap-0.5 text-[#8B95A6]'>
                <ChevronUp className='size-4' strokeWidth={2.25} />
                <ChevronDown className='size-4' strokeWidth={2.25} />
              </span>
            </div>

            <div className='absolute bottom-0 left-[16.5%] top-[164px] z-2 w-[416px] overflow-hidden bg-[#F5F8FC] pt-[116px] shadow-[inset_0_0_36px_rgba(136,153,180,0.12)]'>
              <div className='absolute inset-y-0 left-0 w-[28px] bg-white/80' />
              <div className='absolute inset-y-0 left-[28px] w-px bg-[#EDF2F8]' />
              <div className='px-[18px] pl-[74px]'>
                <div className='h-[45px] w-full rounded-[14px] bg-[#E2E8F1]' />

                <div className='mt-[30px] flex items-center gap-4'>
                  <Folder className='size-5 text-[#8792A3]' />
                  <div className='h-[45px] flex-1 rounded-[14px] bg-[#DCE4EF]' />
                  <ChevronRight className='size-5 text-[#8792A3]' />
                </div>

                <div className='mt-[22px] flex items-center gap-4'>
                  <Folder className='size-5 text-[#8792A3]' />
                  <div className='h-[45px] flex-1 rounded-[14px] bg-[#DCE4EF]' />
                  <ChevronRight className='size-5 text-[#8792A3]' />
                </div>

                <div className='mt-[30px] flex items-center gap-4 text-[#8792A3]'>
                  <UserRound className='size-5' />
                  <span className='text-[20px] leading-none'>Direct Messages</span>
                  <ChevronRight className='ml-auto size-5' />
                </div>

                <div className='mt-[22px] h-[45px] w-full rounded-[14px] bg-[#DCE4EF]' />
                <div className='mt-[28px] h-[45px] w-full rounded-[14px] bg-[#DCE4EF]' />
              </div>
            </div>
          </div>
        )}

        {step === 'invite' && contactsState.status === 'ready' && (
          <InviteContactsPreview
            contacts={contactsState.contacts}
            invitedEmails={invitedContactEmails}
          />
        )}

        {step === 'harness' && (
          <LocalHarnessStepPreview
            installations={harnesses}
            selected={selectedHarness}
            connected={connectedHarness}
            deviceName={harnessDevice.name}
          />
        )}
      </div>
    </div>
  );
};

export default QuestionnaireScreen;

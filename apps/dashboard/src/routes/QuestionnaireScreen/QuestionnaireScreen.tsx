import { ReactElement, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Cookies from 'js-cookie';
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

type StepKey = 'invite' | 'harness';

type ContactsStepState =
  | { status: 'loading' }
  | { status: 'skipped' }
  | { status: 'ready'; contacts: UserContact[]; provider: UserContactsProvider };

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
  // Steps fetched async (invite, harness) slot in after this index; skip them once the user is past it
  const lastFixedStepIndexRef = useRef(0);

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
    ...(contactsState.status === 'ready' ? (['invite'] as StepKey[]) : []),
    ...(harnesses.length > 0 ? (['harness'] as StepKey[]) : []),
  ];
  const clampedStep = Math.min(currentStep, steps.length - 1);
  const step: StepKey | undefined = steps[clampedStep];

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
   * onboarding opens.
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
        },
      });
    } catch {
      // Non-blocking: profile upsert failure shouldn't trap the user on the questionnaire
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

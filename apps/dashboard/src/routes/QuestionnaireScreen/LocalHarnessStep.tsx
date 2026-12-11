import { ReactElement, useState } from 'react';
import { ArrowRight } from '@xyne/icons';
import { Check, Laptop, Loader2 } from 'lucide-react';
import type { LocalHarnessInstallation } from '../../types/electron';
import { setLocalHarnessDefaultProvider } from '../../services/claw/localHarnessService';

export type HarnessProvider = LocalHarnessInstallation['provider'];

/* eslint-disable @typescript-eslint/naming-convention */
const HARNESS_LABEL: Record<HarnessProvider, string> = {
  'claude-code': 'Claude Code',
  'codex-cli': 'Codex CLI',
};

const HARNESS_VENDOR: Record<HarnessProvider, string> = {
  'claude-code': 'Anthropic',
  'codex-cli': 'OpenAI',
};
/* eslint-enable @typescript-eslint/naming-convention */

const PLATFORM_NOUN: Record<string, string> = {
  darwin: 'Mac',
  win32: 'PC',
  linux: 'machine',
};

export const platformNoun = (platform: string): string => PLATFORM_NOUN[platform] ?? 'machine';

export const machineLabel = (deviceName: string): string =>
  deviceName.replace(/\s*\([^)]*\)\s*$/, '').trim() || 'This machine';

const tildify = (binaryPath: string): string => {
  const match = /^(\/Users\/[^/]+|\/home\/[^/]+|[A-Z]:\\Users\\[^\\]+)(.*)$/.exec(binaryPath);
  return match ? `~${match[2]}` : binaryPath;
};

interface PanelProps {
  installations: LocalHarnessInstallation[];
  noun: string;
  selected: HarnessProvider | null;
  onSelect: (provider: HarnessProvider) => void;
  connected: HarnessProvider | null;
  onConnected: (provider: HarnessProvider) => void;
  onBack: (() => void) | undefined;
  onNext: () => void;
}

export const LocalHarnessStepPanel = ({
  installations,
  noun,
  selected,
  onSelect,
  connected,
  onConnected,
  onBack,
  onNext,
}: PanelProps): ReactElement => {
  const [isConnecting, setIsConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const provider = selected ?? installations[0]?.provider ?? null;

  const handleConnect = async (): Promise<void> => {
    const api = window.electronAPI?.localHarness;
    if (!api || !provider || isConnecting) return;
    setIsConnecting(true);
    setError(null);
    try {
      await api.setProviderEnabled(provider, true);
      await setLocalHarnessDefaultProvider(provider).catch(() => null);
      onConnected(provider);
      setTimeout(onNext, 1400);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not connect this ${noun}`);
    } finally {
      setIsConnecting(false);
    }
  };

  return (
    <div className='flex-1 flex flex-col justify-center max-w-[520px] w-full md:absolute md:left-12 lg:left-16 md:top-[276px] md:bottom-[38px] md:w-[calc(100%-96px)] md:max-w-[600px] md:justify-start'>
      <h1 className='text-[28px] leading-[34px] font-bold text-foreground'>
        This {noun} can run your agents
      </h1>
      <p className='mt-2 text-[14px] leading-[22px] text-muted-foreground'>
        {installations.length === 1
          ? `${HARNESS_LABEL[installations[0]!.provider]} is already signed in here.`
          : 'Two coding CLIs are already signed in here.'}{' '}
        Connect one and your agents think on this {noun}, on your own plan. Tools, permissions and
        approvals stay in Xyne.
      </p>

      <div className='mt-[28px] h-px w-full bg-border' />

      <div
        className='mt-[36px] flex flex-col gap-3'
        role='radiogroup'
        aria-label='Which CLI to connect'
      >
        {installations.map(install => {
          const isSelected = install.provider === provider;
          return (
            <button
              key={install.provider}
              type='button'
              role='radio'
              aria-checked={isSelected}
              disabled={isConnecting || connected !== null}
              onClick={() => onSelect(install.provider)}
              className={`flex w-full items-center gap-3 rounded-[9px] border px-[14px] py-[12px] text-left transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed ${
                isSelected
                  ? 'border-[#D93636] bg-[#D93636]/4'
                  : 'border-border bg-background hover:border-muted-foreground/40 hover:bg-accent'
              }`}
              data-track-category='Questionnaire'
              data-track-name='SelectLocalHarness'
              data-track-metadata={JSON.stringify({ provider: install.provider })}
            >
              <span
                className={`flex size-[18px] shrink-0 items-center justify-center rounded-full border transition-colors ${
                  isSelected ? 'border-[#D93636]' : 'border-muted-foreground'
                }`}
              >
                {isSelected && <span className='size-2 rounded-full bg-[#D93636]' />}
              </span>
              <span className='min-w-0 flex-1'>
                <span className='flex items-baseline gap-2'>
                  <span className='text-[14px] leading-[20px] font-semibold text-foreground'>
                    {HARNESS_LABEL[install.provider]}
                  </span>
                  <span className='truncate text-[12px] leading-[18px] text-muted-foreground'>
                    {install.version || HARNESS_VENDOR[install.provider]}
                  </span>
                </span>
                <span className='mt-[3px] block truncate font-mono text-[12px] leading-[16px] text-muted-foreground'>
                  {tildify(install.binaryPath)}
                </span>
              </span>
              <span className='flex shrink-0 items-center gap-1.5 text-[12px] leading-none text-[#15803D] [[data-theme=midnight]_&]:text-status-success'>
                <span className='size-1.5 rounded-full bg-status-success' />
                Signed in
              </span>
            </button>
          );
        })}
      </div>

      {error && (
        <p role='alert' className='mt-4 text-[13px] leading-[20px] text-status-failure'>
          {error}
        </p>
      )}

      {connected ? (
        <p className='mt-[26px] flex items-start gap-2 text-[14px] leading-[22px] text-foreground'>
          <Check className='mt-[3px] size-4 shrink-0 text-status-success' strokeWidth={2.5} />
          <span>
            Connected. Every agent you run will think on this {noun}, using{' '}
            <span className='font-semibold'>{HARNESS_LABEL[connected]}</span>.
          </span>
        </p>
      ) : (
        <div className='mt-auto mb-4 md:mb-0 flex items-center gap-5'>
          {onBack && (
            <button
              type='button'
              onClick={onBack}
              disabled={isConnecting}
              className='text-[14px] text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50'
              data-track-category='Questionnaire'
              data-track-name='LocalHarnessBack'
            >
              Back
            </button>
          )}
          <button
            type='button'
            onClick={() => void handleConnect()}
            disabled={isConnecting || !provider}
            className='inline-flex h-[48px] items-center gap-2.5 px-5 bg-[#D93636] text-white text-[15px] font-semibold rounded-[10px] hover:bg-[#C42F2F] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:bg-muted disabled:text-muted-foreground disabled:ring-1 disabled:ring-inset disabled:ring-muted-foreground/40 disabled:opacity-100 disabled:cursor-not-allowed transition-colors'
            data-track-category='Questionnaire'
            data-track-name='ConnectLocalHarness'
          >
            {isConnecting ? (
              <>
                <Loader2 className='h-4 w-4 animate-spin' />
                Connecting...
              </>
            ) : (
              <>
                Connect this {noun}
                <ArrowRight className='w-4 h-4' />
              </>
            )}
          </button>
          <button
            type='button'
            onClick={onNext}
            disabled={isConnecting}
            className='text-[14px] text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50'
            data-track-category='Questionnaire'
            data-track-name='SkipLocalHarness'
          >
            Not now
          </button>
        </div>
      )}

      <p className='mt-[18px] text-[12px] leading-[18px] text-muted-foreground'>
        You can change this any time in Claw Agents → Settings.
      </p>
    </div>
  );
};

interface PreviewProps {
  installations: LocalHarnessInstallation[];
  selected: HarnessProvider | null;
  connected: HarnessProvider | null;
  deviceName: string;
}

export const LocalHarnessStepPreview = ({
  installations,
  selected,
  connected,
  deviceName,
}: PreviewProps): ReactElement => {
  const provider = connected ?? selected ?? installations[0]?.provider ?? null;

  return (
    <div className='w-[368px] rounded-[16px] border border-border bg-card shadow-[0_18px_38px_rgba(27,36,52,0.13)] overflow-hidden'>
      <div className='h-[48px] flex items-center justify-center border-b border-border'>
        <div className='w-[86px] h-[20px] rounded-full border border-border bg-muted shadow-[inset_0_1px_3px_rgba(20,31,48,0.08)]' />
      </div>

      <div className='px-[26px] pb-[28px] pt-[30px]'>
        <div className='flex items-center gap-3'>
          <div className='flex size-[42px] shrink-0 items-center justify-center rounded-[12px] border border-border bg-muted'>
            <Laptop className='size-5 text-muted-foreground' />
          </div>
          <div className='min-w-0'>
            <p className='truncate text-[15px] leading-[20px] font-semibold text-foreground'>
              {deviceName}
            </p>
            <p className='text-[13px] leading-[18px] text-muted-foreground'>
              {provider ? HARNESS_LABEL[provider] : 'Your machine'}
            </p>
          </div>
        </div>

        <div className='relative my-[22px] ml-[20px] h-[54px] w-px'>
          <div
            className={`absolute inset-0 transition-colors duration-500 ${
              connected
                ? 'bg-status-success'
                : 'bg-[linear-gradient(180deg,hsl(var(--border))_50%,transparent_50%)] bg-size-[1px_6px]'
            }`}
          />
          {!connected && (
            <span className='absolute left-1/2 size-1.5 -translate-x-1/2 rounded-full bg-[#D93636] animate-[railTravelVertical_1.4s_ease-in-out_infinite] motion-reduce:hidden' />
          )}
        </div>

        <div className='flex items-center gap-3'>
          <div className='flex size-[42px] shrink-0 items-center justify-center rounded-[12px] bg-linear-to-b from-[#FF8C8C] to-[#FF4F4F] shadow-[0_8px_18px_rgba(255,79,79,0.24)]'>
            <img src='/svgs/icons/genius-star-white.svg' alt='' className='size-[22px]' />
          </div>
          <div className='min-w-0'>
            <p className='text-[15px] leading-[20px] font-semibold text-foreground'>Xyne Spaces</p>
            <p className='text-[13px] leading-[18px] text-muted-foreground'>
              Tools, permissions and approvals
            </p>
          </div>
        </div>

        <div className='mt-[26px] rounded-[10px] border border-border bg-muted px-[14px] py-[12px]'>
          <p className='text-[13px] leading-[19px] text-foreground/80'>
            {connected
              ? 'Your agents now think on this machine, on your own plan.'
              : 'The model runs here. Everything else keeps running on Xyne.'}
          </p>
        </div>
      </div>
    </div>
  );
};

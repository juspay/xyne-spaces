import { ReactElement, useEffect, useId, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { customEndpointsOffNote, useLlmEndpointPolicy } from '@/services/claw/llmEndpointPolicy';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertCircle,
  CheckCircle2,
  Code2,
  Copy,
  Github,
  KeyRound,
  Loader2,
  Plane,
  Plug,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { cn } from '@/utils/classNames';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { Skeleton } from '@/components/ui/Skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { useAuth } from '@/hooks/useAuth';
import { useClawOrgManageAccess } from '@/hooks/useClawOrganization';
import OrganizationV2 from '@/routes/AIScreen/organization/OrganizationV2';
import { invalidateClawSettings, useClawSettings } from '@/hooks/useClawSettings';
import {
  deleteProviderCredential,
  exchangeClaudeOauth,
  exchangeCodexOauth,
  initiateCopilotGitHubLogin,
  listClaudeModelsForUser,
  listCodexModelsForUser,
  listCopilotModelsForUser,
  listProviderCredentials,
  pollCopilotGitHubLogin,
  startClaudeOauth,
  startCodexOauth,
  type ClaudeOauthFlow,
  type CredentialHealth,
  upsertProviderCredential,
} from '@/services/claw/clawSettingsService';
import { userCredentialScope } from '@/routes/AIScreen/library/agents/detail/persona/credentials/credentialScope';
import {
  credentialHealthKey,
  useCredentialHealth,
} from '@/routes/AIScreen/library/agents/detail/persona/credentials/useCredentialHealth';
import type {
  AuthType,
  ClaudeModelInfo,
  CodexOauthStart,
  GitHubDeviceCode,
  ProviderCredential,
  ProviderId,
  ProviderModelOption,
  ReasoningEffort,
} from '@/services/claw/clawSettingsTypes';
import LocalHarnessSection from './LocalHarnessSection';
import { ClawDevices } from '@/components/ClawDevices/ClawDevices';

const PROVIDER_META: Record<ProviderId, { name: string; description: string; icon: typeof Plane }> =
  {
    copilot: {
      name: 'GitHub Copilot',
      description: 'Code suggestions and autocomplete',
      icon: Plane,
    },
    claude: {
      name: 'Anthropic Claude',
      description: 'Reasoning and coding assistance',
      icon: Sparkles,
    },
    codex: {
      name: 'OpenAI (Codex)',
      description: 'Code generation and editing',
      icon: Code2,
    },
    openrouter: {
      name: 'OpenRouter',
      description: 'One key, many models across providers',
      icon: Plug,
    },
    litellm: {
      name: 'LiteLLM (own key)',
      description: 'Use models allowed by your Grid/LiteLLM key',
      icon: KeyRound,
    },
  };

const PROVIDERS: ProviderId[] = ['copilot', 'claude', 'codex', 'openrouter', 'litellm'];

/* eslint-disable @typescript-eslint/naming-convention */
const DEFAULT_MODEL_BY_PROVIDER: Partial<Record<ProviderId, string>> = {
  claude: 'claude-sonnet-4-5',
  codex: 'gpt-4.1',
};

const DEFAULT_BASE_URL_BY_PROVIDER: Partial<Record<ProviderId, string>> = {
  claude: 'https://api.anthropic.com',
  codex: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
};
/* eslint-enable @typescript-eslint/naming-convention */
const EMPTY_CREDENTIALS: ProviderCredential[] = [];
const DEFAULT_REASONING: ReasoningEffort = 'medium';

/** Stands in for "no model chosen" — Radix Select rejects an empty value. */
const DEFAULT_MODEL_VALUE = '__default__';

const errMsg = (err: unknown, fallback: string): string =>
  err instanceof Error ? err.message : fallback;

const providerDisplayName = (provider: string): string =>
  PROVIDER_META[provider as ProviderId]?.name ?? provider;

const modelLabel = (model: ClaudeModelInfo | ProviderModelOption): string =>
  'displayName' in model ? model.displayName : model.name;

const SectionHeader = ({
  icon,
  title,
  description,
}: {
  icon: typeof Sparkles;
  title: string;
  description: string;
}): ReactElement => {
  const IconComponent = icon;

  return (
    <div className='mb-4'>
      <div className='flex items-center gap-2'>
        <IconComponent className='size-4 text-muted-foreground' />
        <h2 className='text-sm font-semibold text-foreground'>{title}</h2>
      </div>
      <p className='mt-0.5 text-sm text-muted-foreground'>{description}</p>
    </div>
  );
};

const ProviderCard = ({
  id,
  credential,
  health,
  checking,
  isDefault,
  onOpenDialog,
}: {
  id: ProviderId;
  credential: ProviderCredential | undefined;
  health: CredentialHealth | undefined;
  checking: boolean;
  isDefault: boolean;
  onOpenDialog: () => void;
}): ReactElement => {
  const meta = PROVIDER_META[id];
  const Icon = meta.icon;
  const hasKey = credential?.hasApiKey ?? false;
  const isConnected = hasKey && health?.status !== 'invalid';
  const isBroken = hasKey && health?.status === 'invalid';

  return (
    <div
      data-testid={`claw-settings-provider-${id}`}
      className={cn(
        'flex min-h-36 flex-col gap-3 rounded-2xl border p-4 transition-colors',
        isConnected ? 'border-emerald-500/25 bg-emerald-500/5' : 'border-border bg-muted/40',
      )}
    >
      <div className='flex items-start justify-between gap-3'>
        <div className='flex min-w-0 items-center gap-3'>
          <div
            className={cn(
              'flex size-10 shrink-0 items-center justify-center rounded-lg',
              isConnected
                ? 'bg-emerald-500/10 text-emerald-600'
                : 'bg-background text-muted-foreground',
            )}
          >
            <Icon className='size-5' />
          </div>
          <div className='min-w-0'>
            <div className='flex min-w-0 items-center gap-2'>
              <h3 className='truncate text-sm font-semibold text-foreground'>{meta.name}</h3>
              {isDefault && <Badge variant='primary'>Default</Badge>}
            </div>
            <p className='truncate text-xs text-muted-foreground'>{meta.description}</p>
          </div>
        </div>
        {hasKey && checking && <Badge variant='secondary'>Checking…</Badge>}
        {hasKey && !checking && isBroken && <Badge variant='destructive'>Invalid key</Badge>}
        {hasKey && !checking && !isBroken && (
          <Badge variant='success' className='gap-1'>
            <span className='size-1.5 rounded-full bg-white' />
            Connected
          </Badge>
        )}
      </div>

      {isBroken && health?.message && (
        <p className='line-clamp-2 text-xs text-destructive' title={health.message}>
          {health.message}
        </p>
      )}

      {isConnected && credential?.model && (
        <p className='text-xs text-muted-foreground'>
          Model: <span className='font-medium text-foreground'>{credential.model}</span>
        </p>
      )}

      <div className='mt-auto flex justify-end'>
        <Button
          size='default'
          variant={isConnected ? 'secondary' : 'default'}
          onClick={onOpenDialog}
          data-track-category='claw-settings'
          data-track-name='OPEN_SETTINGS_DIALOG'
        >
          {isConnected ? 'Configure' : 'Connect'}
        </Button>
      </div>
    </div>
  );
};

const AIProvidersSection = ({
  credentials,
  defaultProvider,
  loading,
  userId,
  onMutate,
}: {
  credentials: ProviderCredential[];
  defaultProvider: string | null;
  loading: boolean;
  userId: string;
  onMutate: () => Promise<void>;
}): ReactElement => {
  const [activeDialog, setActiveDialog] = useState<ProviderId | null>(null);
  const credentialMap = useMemo(
    () => new Map(credentials.map(credential => [credential.provider, credential])),
    [credentials],
  );
  const scope = useMemo(() => userCredentialScope(userId), [userId]);
  const keyedProviders = useMemo(
    () =>
      credentials.filter(credential => credential.hasApiKey).map(credential => credential.provider),
    [credentials],
  );
  const health = useCredentialHealth(scope, keyedProviders, !loading);

  return (
    <section>
      <SectionHeader
        icon={Sparkles}
        title='AI Providers'
        description='Your own keys and logins, used on Xyne’s servers. When an agent you run uses one of these providers, your key replaces the agent’s and the cost goes to you. Leave a provider empty to use the agent’s own key.'
      />

      {loading ? (
        <div className='grid grid-cols-1 gap-3 lg:grid-cols-3'>
          {PROVIDERS.map(provider => (
            <Skeleton key={provider} className='h-36 rounded-2xl' />
          ))}
        </div>
      ) : (
        <div className='grid grid-cols-1 gap-3 lg:grid-cols-3'>
          {PROVIDERS.map(provider => (
            <ProviderCard
              key={provider}
              id={provider}
              credential={credentialMap.get(provider)}
              health={health.byProvider.get(provider)}
              checking={health.checking.has(provider)}
              isDefault={provider === defaultProvider}
              onOpenDialog={() => setActiveDialog(provider)}
            />
          ))}
        </div>
      )}

      {activeDialog && (
        <ProviderConfigDialog
          provider={activeDialog}
          userId={userId}
          onClose={() => setActiveDialog(null)}
          onMutate={onMutate}
        />
      )}
    </section>
  );
};

const ProviderConfigDialog = ({
  provider,
  userId,
  onClose,
  onMutate,
}: {
  provider: ProviderId;
  userId: string;
  onClose: () => void;
  onMutate: () => Promise<void>;
}): ReactElement => {
  const meta = PROVIDER_META[provider];

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onClose();
      }}
      title={meta.name}
      description={meta.description}
      className='max-w-xl'
    >
      <div className='flex max-h-[85vh] flex-col overflow-y-auto p-6'>
        <div className='mb-5'>
          <h2 className='text-base font-semibold text-foreground'>{meta.name}</h2>
          <p className='text-sm text-muted-foreground'>{meta.description}</p>
        </div>
        {provider === 'copilot' ? (
          <CopilotConfigForm userId={userId} onMutate={onMutate} onClose={onClose} />
        ) : (
          <GenericProviderConfigForm
            provider={provider}
            userId={userId}
            onMutate={onMutate}
            onClose={onClose}
          />
        )}
      </div>
    </Dialog>
  );
};

const CopilotConfigForm = ({
  userId,
  onMutate,
  onClose,
}: {
  userId: string;
  onMutate: () => Promise<void>;
  onClose: () => void;
}): ReactElement => {
  const [device, setDevice] = useState<GitHubDeviceCode | null>(null);
  const [polling, setPolling] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<ProviderModelOption[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const [currentModel, setCurrentModel] = useState('');

  useEffect(() => {
    let cancelled = false;
    listProviderCredentialsForDialog(userId, 'copilot')
      .then(credential => {
        if (cancelled) return;
        setHasKey(credential?.hasApiKey ?? false);
        setCurrentModel(credential?.model ?? '');
      })
      .catch(() => undefined);
    return (): void => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    if (!hasKey) return undefined;
    let cancelled = false;
    setModelsError(null);
    listCopilotModelsForUser(userId)
      .then(rows => {
        if (!cancelled) setModels(rows);
      })
      .catch(err => {
        if (!cancelled) setModelsError(errMsg(err, 'Failed to load models'));
      });
    return (): void => {
      cancelled = true;
    };
  }, [hasKey, userId]);

  useEffect(() => {
    if (!polling || !device) return undefined;
    let cancelled = false;

    const run = async (): Promise<void> => {
      while (!cancelled) {
        await new Promise(resolve => setTimeout(resolve, (device.interval + 1) * 1000));
        if (cancelled) break;
        try {
          const result = await pollCopilotGitHubLogin(userId);
          if (result.status === 'approved') {
            setPolling(false);
            setDevice(null);
            await onMutate();
            toast.success('GitHub Copilot connected');
            onClose();
            break;
          }
          if (result.status === 'slow_down') {
            await new Promise(resolve => setTimeout(resolve, 5000));
          }
        } catch (err) {
          if (!cancelled) {
            setError(errMsg(err, 'Polling failed'));
            setPolling(false);
          }
          break;
        }
      }
    };

    void run();
    return (): void => {
      cancelled = true;
    };
  }, [polling, device, userId, onMutate, onClose]);

  const startLogin = async (): Promise<void> => {
    setStarting(true);
    setError(null);
    try {
      const nextDevice = await initiateCopilotGitHubLogin(userId);
      setDevice(nextDevice);
      setPolling(true);
      window.open(nextDevice.verificationUri, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(errMsg(err, 'Failed to start GitHub login'));
    } finally {
      setStarting(false);
    }
  };

  const handleModelChange = async (model: string): Promise<void> => {
    setSaving(true);
    try {
      await upsertProviderCredential(userId, 'copilot', { model });
      setCurrentModel(model);
      await onMutate();
      toast.success('Copilot model saved');
    } catch (err) {
      toast.error(errMsg(err, 'Failed to save model'));
    } finally {
      setSaving(false);
    }
  };

  const handleDisconnect = async (): Promise<void> => {
    setSaving(true);
    try {
      await deleteProviderCredential(userId, 'copilot');
      await onMutate();
      toast.success('GitHub Copilot disconnected');
      onClose();
    } catch (err) {
      toast.error(errMsg(err, 'Disconnect failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className='flex flex-col gap-4'>
      {!hasKey && !device && (
        <div className='flex flex-col gap-3'>
          <p className='text-sm text-muted-foreground'>
            Connect your GitHub account to use Copilot-powered code suggestions across all agents.
          </p>
          <Button
            size='lg'
            onClick={() => void startLogin()}
            data-track-category='claw-settings'
            data-track-name='START_GITHUB_LOGIN'
            disabled={starting}
          >
            {starting ? <Loader2 className='size-4 animate-spin' /> : <Plug className='size-4' />}
            {starting ? 'Starting...' : 'Log in with GitHub'}
          </Button>
        </div>
      )}

      {hasKey && (
        <div className='flex flex-col gap-4'>
          <div className='flex items-center gap-2 text-sm text-emerald-600'>
            <CheckCircle2 className='size-4' />
            <span>Connected via GitHub</span>
          </div>

          {models && models.length > 0 && (
            <LabeledSelect
              label='Model'
              value={currentModel}
              options={models.map(model => ({ value: model.id, label: model.name }))}
              disabled={saving}
              onValueChange={handleModelChange}
            />
          )}
          {modelsError && <p className='text-xs text-amber-600'>{modelsError}</p>}

          <div className='flex gap-2'>
            <Button
              size='lg'
              variant='secondary'
              onClick={() => void startLogin()}
              data-track-category='claw-settings'
              data-track-name='RESTART_GITHUB_LOGIN'
              disabled={starting || saving}
            >
              <Github className='size-4' />
              Reconnect
            </Button>
            <Button
              size='lg'
              variant='destructive'
              onClick={() => void handleDisconnect()}
              data-track-category='claw-settings'
              data-track-name='DISCONNECT_GITHUB'
              disabled={saving}
            >
              <Trash2 className='size-4' />
              Disconnect
            </Button>
          </div>
        </div>
      )}

      {device && (
        <div className='flex flex-col gap-3 rounded-xl border border-border bg-muted/40 p-4'>
          <p className='text-sm text-muted-foreground'>Enter this code on GitHub to authorize:</p>
          <div className='flex items-center gap-2'>
            <code className='rounded-md border border-border bg-background px-3 py-2 font-mono text-lg tracking-widest text-foreground'>
              {device.userCode}
            </code>
            <Button
              size='icon'
              variant='ghost'
              aria-label='Copy GitHub authorization code'
              onClick={() => void navigator.clipboard.writeText(device.userCode)}
              data-track-category='claw-settings'
              data-track-name='COPY_GITHUB_DEVICE_CODE'
            >
              <Copy className='size-4' />
            </Button>
          </div>
          <a
            href={device.verificationUri}
            target='_blank'
            rel='noreferrer'
            className='text-sm font-medium text-(--mention-color) underline underline-offset-2'
          >
            {device.verificationUri}
          </a>
          {polling && (
            <div className='flex items-center gap-2 text-xs text-muted-foreground'>
              <Loader2 className='size-3.5 animate-spin' />
              Waiting for authorization...
            </div>
          )}
        </div>
      )}

      {error && <p className='text-sm text-destructive'>{error}</p>}
    </div>
  );
};

const GenericProviderConfigForm = ({
  provider,
  userId,
  onMutate,
  onClose,
}: {
  provider: Exclude<ProviderId, 'copilot'>;
  userId: string;
  onMutate: () => Promise<void>;
  onClose: () => void;
}): ReactElement => {
  const isClaude = provider === 'claude';
  const isCodex = provider === 'codex';
  const isLitellm = provider === 'litellm';
  const endpointsOffNote = customEndpointsOffNote(useLlmEndpointPolicy());
  // Only these two have an OAuth flow and a fetchable model catalogue; the rest
  // are plain API-key providers. LiteLLM additionally has no reasoning knob —
  // the same rules credentialForm.ts encodes for the agent-level form.
  const hasOauthOption = isClaude || isCodex;
  const hasModelCatalog = isClaude || isCodex;
  const [existing, setExisting] = useState<ProviderCredential | undefined>();
  const [apiKey, setApiKey] = useState('');
  const [authType, setAuthType] = useState<AuthType>('api_key');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(DEFAULT_REASONING);
  const [models, setModels] = useState<Array<ClaudeModelInfo | ProviderModelOption> | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codexFlow, setCodexFlow] = useState<CodexOauthStart | null>(null);
  const [codexCode, setCodexCode] = useState('');
  const [codexBusy, setCodexBusy] = useState(false);
  const [claudeFlow, setClaudeFlow] = useState<ClaudeOauthFlow | null>(null);
  const [claudeCode, setClaudeCode] = useState('');
  const [claudeBusy, setClaudeBusy] = useState(false);
  // Bumped after a sign-in lands, so the models effect re-runs against the
  // credential that now exists. `hasKey` comes from the parent's snapshot and
  // does not update until it refetches, which is too late for this dialog.
  const [credentialNonce, setCredentialNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    listProviderCredentialsForDialog(userId, provider)
      .then(credential => {
        if (cancelled) return;
        setExisting(credential);
        setModel(credential?.model ?? DEFAULT_MODEL_BY_PROVIDER[provider] ?? '');
        setBaseUrl(credential?.baseUrl ?? DEFAULT_BASE_URL_BY_PROVIDER[provider] ?? '');
        setAuthType(credential?.authType === 'oauth_token' ? 'oauth_token' : 'api_key');
        if (
          credential?.reasoningEffort === 'low' ||
          credential?.reasoningEffort === 'medium' ||
          credential?.reasoningEffort === 'high'
        ) {
          setReasoningEffort(credential.reasoningEffort);
        }
      })
      .catch(() => undefined);
    return (): void => {
      cancelled = true;
    };
  }, [provider, userId]);

  const hasKey = existing?.hasApiKey ?? false;
  const dialogScope = useMemo(() => userCredentialScope(userId), [userId]);
  const dialogHealth = useCredentialHealth(dialogScope, hasKey ? [provider] : [], hasKey);
  const keyHealth = dialogHealth.byProvider.get(provider);
  const healthChecking = dialogHealth.checking.has(provider);
  const isOauth = authType === 'oauth_token';

  useEffect(() => {
    if (!hasModelCatalog) return undefined;
    if (!hasKey && credentialNonce === 0) return undefined;
    let cancelled = false;
    setModelsError(null);
    const fetcher = isClaude ? listClaudeModelsForUser : listCodexModelsForUser;
    fetcher(userId)
      .then(rows => {
        if (!cancelled) setModels(rows);
      })
      .catch(err => {
        if (!cancelled) {
          setModels(null);
          setModelsError(errMsg(err, 'Failed to load models'));
        }
      });
    return (): void => {
      cancelled = true;
    };
  }, [hasKey, userId, isClaude, hasModelCatalog, credentialNonce]);

  const handleSave = async (): Promise<void> => {
    if (!apiKey && !hasKey) {
      setError(isOauth && isClaude ? 'OAuth token is required' : 'API key is required');
      return;
    }
    // The endpoint and key type are sealed with the key: without a new key they
    // can't change, so ask for the key instead of letting the save fail.
    const savedBaseUrl = existing?.baseUrl ?? DEFAULT_BASE_URL_BY_PROVIDER[provider] ?? '';
    const sentBaseUrl = endpointsOffNote ? '' : baseUrl;
    const baseUrlChanged =
      sentBaseUrl.trim() !== savedBaseUrl && !(endpointsOffNote && !existing?.baseUrl);
    const authTypeChanged = !isLitellm && authType !== (existing?.authType ?? 'api_key');
    if (!apiKey && (baseUrlChanged || authTypeChanged)) {
      setError(`Type the key again to change the ${baseUrlChanged ? 'base URL' : 'key type'}.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await upsertProviderCredential(userId, provider, {
        model,
        ...(isLitellm ? {} : { reasoningEffort }),
        // Endpoint and key type travel only with a new key (they are sealed with it). With
        // custom endpoints off the field is disabled: clear it, so the provider's own endpoint is used.
        ...(apiKey ? { apiKey, baseUrl: sentBaseUrl, ...(isLitellm ? {} : { authType }) } : {}),
      });
      await onMutate();
      toast.success(`${providerDisplayName(provider)} settings saved`);
      onClose();
    } catch (err) {
      const message = errMsg(err, 'Save failed');
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    setDeleting(true);
    setError(null);
    try {
      await deleteProviderCredential(userId, provider);
      await onMutate();
      toast.success(`${providerDisplayName(provider)} removed`);
      onClose();
    } catch (err) {
      const message = errMsg(err, 'Remove failed');
      setError(message);
      toast.error(message);
    } finally {
      setDeleting(false);
    }
  };

  const startCodexOAuth = async (): Promise<void> => {
    setCodexBusy(true);
    setError(null);
    try {
      const flow = await startCodexOauth(userId);
      setCodexFlow(flow);
      window.open(flow.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(errMsg(err, 'Failed to start sign-in'));
    } finally {
      setCodexBusy(false);
    }
  };

  const startClaudeOAuth = async (): Promise<void> => {
    setClaudeBusy(true);
    setError(null);
    try {
      const flow = await startClaudeOauth(userId);
      setClaudeFlow(flow);
      window.open(flow.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(errMsg(err, 'Failed to start sign-in'));
    } finally {
      setClaudeBusy(false);
    }
  };

  const completeClaudeOAuth = async (): Promise<void> => {
    if (!claudeFlow) return;
    setClaudeBusy(true);
    setError(null);
    try {
      await exchangeClaudeOauth(userId, { code: claudeCode.trim(), state: claudeFlow.state });
      setClaudeFlow(null);
      setClaudeCode('');
      await onMutate();
      // Stay open: the credential exists now, so the model list becomes
      // fetchable and the user still has to pick one before saving.
      setCredentialNonce(nonce => nonce + 1);
      toast.success('Anthropic Claude connected — pick a model');
    } catch (err) {
      setError(errMsg(err, 'Sign-in failed'));
    } finally {
      setClaudeBusy(false);
    }
  };

  const completeCodexOAuth = async (): Promise<void> => {
    if (!codexFlow) return;
    setCodexBusy(true);
    setError(null);
    try {
      await exchangeCodexOauth(userId, { code: codexCode.trim(), state: codexFlow.state });
      await onMutate();
      toast.success('OpenAI connected');
      onClose();
    } catch (err) {
      setError(errMsg(err, 'Sign-in failed'));
    } finally {
      setCodexBusy(false);
    }
  };

  return (
    <div className='flex flex-col gap-4'>
      {hasKey && keyHealth?.status === 'invalid' ? (
        <div className='flex flex-col gap-1'>
          <div className='flex items-center gap-2 text-sm text-destructive'>
            <AlertCircle className='size-4' />
            <span>Invalid key</span>
          </div>
          {keyHealth.message && <p className='text-xs text-destructive'>{keyHealth.message}</p>}
        </div>
      ) : (
        hasKey && (
          <div className='flex items-center gap-2 text-sm text-emerald-600'>
            <CheckCircle2 className='size-4' />
            <span>{healthChecking ? 'Checking…' : 'Connected'}</span>
          </div>
        )
      )}

      {hasOauthOption && (
        <div>
          <span className='mb-1.5 block text-xs font-medium text-muted-foreground'>
            Auth method
          </span>
          <div className='grid grid-cols-2 gap-2'>
            <AuthMethodOption
              label='API Key'
              sublabel={isClaude ? 'Usage-based, Console key' : 'Usage-based, Platform key'}
              selected={authType === 'api_key'}
              onSelect={() => setAuthType('api_key')}
            />
            <AuthMethodOption
              label={isClaude ? 'OAuth Token' : 'ChatGPT OAuth Token'}
              sublabel={isClaude ? 'Pro/Max subscription' : 'ChatGPT Plus/Pro subscription'}
              selected={authType === 'oauth_token'}
              onSelect={() => setAuthType('oauth_token')}
            />
          </div>

          {isOauth && isClaude && (
            <div className='mt-2 flex flex-col gap-2 rounded-lg border border-(--claw-ai-border) bg-(--claw-ai-surface) px-3 py-2.5 text-xs text-(--claw-ai-fg)'>
              {!claudeFlow ? (
                <>
                  <p>
                    Sign in with your Claude account. This captures a refreshable token, so it
                    won&apos;t silently expire like a pasted one.
                  </p>
                  <Button
                    size='default'
                    onClick={() => void startClaudeOAuth()}
                    disabled={claudeBusy}
                  >
                    {claudeBusy ? (
                      <Loader2 className='size-4 animate-spin' />
                    ) : (
                      <KeyRound className='size-4' />
                    )}
                    {claudeBusy ? 'Opening...' : 'Sign in with Claude'}
                  </Button>
                  <p className='text-muted-foreground'>
                    Or run <code className='rounded bg-background px-1'>claude setup-token</code>{' '}
                    and paste the token below.
                  </p>
                </>
              ) : (
                <>
                  <p>
                    Paste the code Anthropic shows you below.{' '}
                    <a
                      href={claudeFlow.url}
                      target='_blank'
                      rel='noopener noreferrer'
                      className='underline underline-offset-2'
                    >
                      Re-open tab
                    </a>
                  </p>
                  <Input
                    value={claudeCode}
                    onChange={event => setClaudeCode(event.target.value)}
                    placeholder='Paste code or callback URL'
                  />
                  <div className='flex gap-2'>
                    <Button
                      size='default'
                      onClick={() => void completeClaudeOAuth()}
                      disabled={claudeBusy || !claudeCode.trim()}
                    >
                      {claudeBusy ? 'Verifying...' : 'Complete sign-in'}
                    </Button>
                    <Button
                      size='default'
                      variant='ghost'
                      onClick={() => {
                        setClaudeFlow(null);
                        setClaudeCode('');
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}

          {isOauth && isCodex && (
            <div className='mt-2 flex flex-col gap-2 rounded-lg border border-(--claw-ai-border) bg-(--claw-ai-surface) px-3 py-2.5 text-xs text-(--claw-ai-fg)'>
              {!codexFlow ? (
                <Button
                  size='default'
                  onClick={() => void startCodexOAuth()}
                  data-track-category='claw-settings'
                  data-track-name='START_CODEX_OAUTH'
                  disabled={codexBusy}
                >
                  {codexBusy ? (
                    <Loader2 className='size-4 animate-spin' />
                  ) : (
                    <KeyRound className='size-4' />
                  )}
                  {codexBusy ? 'Opening...' : 'Sign in with ChatGPT'}
                </Button>
              ) : (
                <>
                  <p>
                    Paste the code from the OpenAI page below.{' '}
                    <a
                      href={codexFlow.url}
                      target='_blank'
                      rel='noopener noreferrer'
                      className='underline underline-offset-2'
                    >
                      Re-open tab
                    </a>
                  </p>
                  <Input
                    value={codexCode}
                    onChange={event => setCodexCode(event.target.value)}
                    placeholder='Paste code or callback URL'
                  />
                  <div className='flex gap-2'>
                    <Button
                      size='default'
                      onClick={() => void completeCodexOAuth()}
                      data-track-category='claw-settings'
                      data-track-name='COMPLETE_CODEX_OAUTH'
                      disabled={codexBusy || !codexCode.trim()}
                    >
                      {codexBusy ? 'Verifying...' : 'Complete sign-in'}
                    </Button>
                    <Button
                      size='default'
                      variant='ghost'
                      onClick={() => {
                        setCodexFlow(null);
                        setCodexCode('');
                      }}
                      data-track-category='claw-settings'
                      data-track-name='CANCEL_CODEX_OAUTH'
                    >
                      Cancel
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {(!isOauth || isClaude) && (
        <LabeledInput
          type='password'
          label={isOauth && isClaude ? 'OAuth Token' : 'API Key'}
          value={apiKey}
          onChange={setApiKey}
          placeholder={hasKey ? '••••••••' : 'sk-...'}
          hint={hasKey ? 'Leave blank to keep current' : undefined}
        />
      )}

      <div>
        <span className='mb-1.5 block text-xs font-medium text-muted-foreground'>Model</span>
        {models && models.length > 0 ? (
          // Radix Select cannot hold an empty string, so "no model chosen" is
          // carried by a sentinel and mapped back to '' on the way out — the
          // API treats a blank model as "use the platform default".
          <Select
            value={model || DEFAULT_MODEL_VALUE}
            onValueChange={value => setModel(value === DEFAULT_MODEL_VALUE ? '' : value)}
          >
            <SelectTrigger className='w-full'>
              <SelectValue placeholder='Use default' />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={DEFAULT_MODEL_VALUE}>Use default</SelectItem>
              {models.map(option => (
                <SelectItem key={option.id} value={option.id}>
                  {modelLabel(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Input value={model} onChange={event => setModel(event.target.value)} />
        )}
        {modelsError && (
          <p className='mt-1 line-clamp-2 text-xs text-amber-600' title={modelsError}>
            Could not fetch models — {modelsError}
          </p>
        )}
      </div>

      <LabeledInput
        label='Base URL'
        value={endpointsOffNote ? '' : baseUrl}
        onChange={setBaseUrl}
        disabled={Boolean(endpointsOffNote)}
        {...(endpointsOffNote
          ? { hint: endpointsOffNote }
          : isLitellm
            ? { hint: 'Leave blank to use the platform LiteLLM proxy' }
            : {})}
      />

      {!isLitellm && (
        <>
          <LabeledSelect
            label='Reasoning Effort'
            value={reasoningEffort}
            options={[
              { value: 'low', label: 'Low - fastest, minimal think time' },
              { value: 'medium', label: 'Medium - balanced (default)' },
              { value: 'high', label: 'High - deepest reasoning, slowest' },
            ]}
            onValueChange={value => {
              if (value === 'low' || value === 'medium' || value === 'high') {
                setReasoningEffort(value);
              }
            }}
          />
          <p className='-mt-3 text-xs text-muted-foreground'>
            Only applies to reasoning-capable models. Lower means faster per-turn responses.
          </p>
        </>
      )}

      {error && <p className='text-sm text-destructive'>{error}</p>}

      <div className='flex items-center justify-end gap-2 pt-2'>
        {hasKey && (
          <Button
            size='lg'
            variant='ghost'
            onClick={() => void handleDelete()}
            data-track-category='claw-settings'
            data-track-name='DELETE_MODEL_PROVIDER'
            disabled={deleting || saving}
          >
            {deleting ? 'Removing...' : 'Remove'}
          </Button>
        )}
        <Button
          size='lg'
          onClick={() => void handleSave()}
          data-track-category='claw-settings'
          data-track-name='SAVE_MODEL_PROVIDER'
          loading={saving}
          disabled={!apiKey && !hasKey}
        >
          {hasKey ? 'Save changes' : 'Connect'}
        </Button>
      </div>
    </div>
  );
};

const AuthMethodOption = ({
  label,
  sublabel,
  selected,
  onSelect,
}: {
  label: string;
  sublabel: string;
  selected: boolean;
  onSelect: () => void;
}): ReactElement => (
  <button
    type='button'
    aria-current={selected ? 'true' : undefined}
    onClick={onSelect}
    data-track-category='claw-settings'
    data-track-name={`SelectAuthMethod-${label}`}
    className={cn(
      'flex min-h-16 flex-col gap-0.5 rounded-lg border px-3 py-2.5 text-left transition-colors',
      selected
        ? 'border-(--claw-ai-border) bg-(--claw-ai-surface) text-(--claw-ai-fg)'
        : 'border-border bg-background text-foreground hover:bg-muted',
    )}
  >
    <span className='text-sm font-medium'>{label}</span>
    <span className='text-xs text-muted-foreground'>{sublabel}</span>
  </button>
);

const LabeledInput = ({
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
  hint,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
  hint?: string | undefined;
  disabled?: boolean;
}): ReactElement => (
  <LabeledInputInner
    label={label}
    value={value}
    onChange={onChange}
    type={type}
    placeholder={placeholder}
    hint={hint}
    disabled={disabled}
  />
);

const LabeledInputInner = ({
  label,
  value,
  onChange,
  type,
  placeholder,
  hint,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type: string;
  placeholder?: string | undefined;
  hint?: string | undefined;
  disabled: boolean;
}): ReactElement => {
  const id = useId();
  return (
    <div>
      <label className='mb-1.5 block text-xs font-medium text-muted-foreground' htmlFor={id}>
        {label}
      </label>
      <Input
        id={id}
        type={type}
        value={value}
        onChange={event => onChange(event.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {hint && (
        <p id={`${id}-hint`} className='mt-1 text-xs text-muted-foreground'>
          {hint}
        </p>
      )}
    </div>
  );
};

const LabeledSelect = ({
  label,
  value,
  options,
  disabled,
  onValueChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  disabled?: boolean | undefined;
  onValueChange: (value: string) => void | Promise<void>;
}): ReactElement => (
  <div>
    <span className='mb-1.5 block text-xs font-medium text-muted-foreground'>{label}</span>
    <Select
      value={value}
      onValueChange={value => void onValueChange(value)}
      disabled={disabled ?? false}
    >
      <SelectTrigger className='w-full'>
        <SelectValue placeholder='Use default' />
      </SelectTrigger>
      <SelectContent>
        {options.map(option => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  </div>
);

async function listProviderCredentialsForDialog(
  userId: string,
  provider: string,
): Promise<ProviderCredential | undefined> {
  const credentials = await listProviderCredentials(userId);
  return credentials.find(credential => credential.provider === provider);
}

const SETTINGS_TABS = [
  { id: 'personal', label: 'Personal' },
  { id: 'organization', label: 'Organization' },
];

const ClawSettingsScreen = (): ReactElement => {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  // Organization is for its owners and admins, as the sidebar entry it replaced was.
  const { canManage: canManageOrg } = useClawOrgManageAccess();
  const tab =
    canManageOrg && searchParams.get('tab') === 'organization' ? 'organization' : 'personal';
  const setTab = (next: string): void => {
    // The organization view's own params (`view`, `q`) don't carry over.
    setSearchParams(next === 'organization' ? { tab: next } : {}, { replace: true });
  };
  const userId = user?.id ?? '';
  const queryClient = useQueryClient();
  const { data, isLoading, isError, error } = useClawSettings();

  const credentials = data?.credentials ?? EMPTY_CREDENTIALS;
  const connectedProviders = useMemo(
    () =>
      credentials.filter(credential => credential.hasApiKey).map(credential => credential.provider),
    [credentials],
  );
  const defaultProvider = connectedProviders[0] ?? null;
  const invalidateSettings = async (): Promise<void> => {
    await invalidateClawSettings(queryClient, userId);
    await queryClient.invalidateQueries({
      queryKey: credentialHealthKey(userCredentialScope(userId)),
    });
    await queryClient.invalidateQueries({ queryKey: ['claw-provider-models'] });
  };

  return (
    <div className='mx-auto w-full max-w-5xl px-6 pt-4 pb-16'>
      <div className='mb-6 flex flex-col gap-3'>
        <h1 className='text-lg font-semibold text-foreground'>Settings</h1>
        {canManageOrg && (
          <Tabs
            items={SETTINGS_TABS}
            activeId={tab}
            onSelect={setTab}
            trackCategory='Claw Settings'
            trackPrefix='Settings tab'
          />
        )}
        {tab === 'personal' && (
          <p className='text-sm text-muted-foreground'>
            Your own AI setup. It applies only to runs you start; an agent&apos;s shared keys are on
            its Model card.
          </p>
        )}
      </div>

      {tab === 'organization' ? (
        <OrganizationV2 />
      ) : (
        <>
          {isError && (
            <div className='mb-6 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive'>
              {error?.message ?? 'Failed to load settings'}
            </div>
          )}

          <div className='space-y-8'>
            <LocalHarnessSection />
            <AIProvidersSection
              credentials={credentials}
              defaultProvider={defaultProvider}
              loading={isLoading}
              userId={userId}
              onMutate={invalidateSettings}
            />
            <ClawDevices />
          </div>
        </>
      )}
    </div>
  );
};

export default ClawSettingsScreen;

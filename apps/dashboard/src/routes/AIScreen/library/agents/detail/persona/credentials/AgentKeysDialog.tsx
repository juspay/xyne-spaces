import { useEffect, useState, type ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MultipleCrossCancelDefault, PencilEditLine, PlusDefault } from '@xyne/icons';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/Button/index';
import { Skeleton } from '@/components/ui/Skeleton';
import { Pill, type PillTone } from '../../../../shared/primitives/Pill';
import { V2Dialog } from '../../../../shared/primitives/V2Dialog';
import type { AgentProviderCredentialStatus } from './agentCredentialsService';
import { CredentialFormFields } from './CredentialFormFields';
import { useLlmEndpointPolicy } from '@/services/claw/llmEndpointPolicy';
import type { CredentialScope } from './credentialScope';
import {
  CREDENTIAL_PROVIDERS,
  CREDENTIAL_PROVIDER_LABELS,
  EMPTY_CREDENTIAL_FORM,
  formFromCredential,
  supportsOauth,
  supportsReasoning,
  type CredentialForm,
  type CredentialProvider,
} from './credentialForm';
import {
  agentCredentialsKey,
  useAgentCredentialMutations,
  useAgentCredentials,
} from './useAgentCredentials';
import { credentialHealthKey, useCredentialHealth } from './useCredentialHealth';
import type { CredentialHealth } from '@/services/claw/clawSettingsService';

const ICON_BUTTON =
  'flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40';

const SECTION_LABEL = 'text-sm font-medium leading-[1.2] tracking-[-0.1px] text-foreground';

interface AgentKeysDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Whose credentials this manages — an agent's, or the signed-in user's. */
  scope: CredentialScope;
  canManage: boolean;
  /** Preselected when opened from a card that already named a provider. */
  initialProvider?: string;
}

const label = (provider: string): string => CREDENTIAL_PROVIDER_LABELS[provider] ?? provider;

const HEALTH_PILL = new Map<string, { tone: PillTone; label: string }>([
  ['ok', { tone: 'success', label: 'Connected' }],
  ['invalid', { tone: 'danger', label: 'Invalid key' }],
  ['model-unavailable', { tone: 'warning', label: 'Model unavailable' }],
  ['missing', { tone: 'neutral', label: 'No key' }],
  ['unknown', { tone: 'neutral', label: 'Unverified' }],
]);

function healthPill(health: CredentialHealth | undefined, checking: boolean): ReactElement {
  if (checking) {
    return <Pill tone='neutral'>Checking…</Pill>;
  }
  const pill = HEALTH_PILL.get(health?.status ?? 'unknown');
  return <Pill tone={pill?.tone ?? 'neutral'}>{pill?.label ?? 'Unverified'}</Pill>;
}

function summarise(entry: AgentProviderCredentialStatus): string {
  if (entry.sharedCredentialName) return `Shared — ${entry.sharedCredentialName}`;
  const parts = [entry.model, entry.baseUrl, entry.reasoningEffort].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : (entry.authType ?? 'Configured');
}

export function AgentKeysDialog({
  open,
  onOpenChange,
  scope,
  canManage,
  initialProvider,
}: AgentKeysDialogProps): ReactElement {
  const queryClient = useQueryClient();
  const isUserScope = scope.kind === 'user';
  const { data: credentials, isLoading } = useAgentCredentials(scope, open);
  const { save, remove, saving, removing } = useAgentCredentialMutations(scope);
  const customEndpoints = useLlmEndpointPolicy(open)?.customEndpoints ?? true;

  const [form, setForm] = useState<CredentialForm | null>(null);
  const [editingProvider, setEditingProvider] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Opened from a card that already named a provider: land straight on its
  // form instead of the list, so the user does not pick it twice.
  useEffect(() => {
    if (!open || !initialProvider) return;
    setForm({
      ...EMPTY_CREDENTIAL_FORM,
      provider: initialProvider as CredentialForm['provider'],
      authType: supportsOauth(initialProvider) ? 'oauth_token' : 'api_key',
    });
    setEditingProvider(null);
  }, [open, initialProvider]);

  const configured = (credentials ?? []).filter(entry => entry.configured);
  const configuredKeys = new Set(configured.map(entry => entry.provider));
  const health = useCredentialHealth(
    scope,
    configured.map(entry => entry.provider),
    open && form === null,
  );
  const available = CREDENTIAL_PROVIDERS.filter(provider => !configuredKeys.has(provider));

  // Opened for one named provider, so there is no list behind the form —
  // cancelling or finishing closes rather than revealing one.
  const singleProvider = Boolean(initialProvider);

  const reset = (): void => {
    setSaveError(null);
    if (singleProvider) {
      onOpenChange(false);
      return;
    }
    setForm(null);
    setEditingProvider(null);
  };

  const editing = editingProvider !== null;
  // The OAuth exchange writes the credential itself, so Save only carries the
  // model/base-URL fields — requiring a pasted key there is what made the
  // OAuth option unusable.
  const oauthPath =
    form !== null && form.authType === 'oauth_token' && supportsOauth(form.provider);
  const canSubmit = form !== null && (editing || oauthPath || form.apiKey.trim().length > 0);

  const submit = async (): Promise<void> => {
    if (!form || !canSubmit) return;
    setSaveError(null);
    const typedKey = form.apiKey.trim();
    // With custom endpoints off the field is disabled: send none, so the provider's own endpoint is used.
    const baseUrl = customEndpoints ? form.baseUrl.trim() : '';
    // The endpoint and key type are sealed with the key: without a new key they
    // can't change, so ask for the key instead of letting the save fail.
    const saved = configured.find(entry => entry.provider === form.provider);
    if (saved && !typedKey) {
      const baseUrlChanged = customEndpoints && baseUrl !== (saved.baseUrl ?? '');
      const authTypeChanged = form.authType !== (saved.authType ?? 'api_key');
      if (baseUrlChanged || authTypeChanged) {
        setSaveError(
          `Type the key again to change the ${baseUrlChanged ? 'base URL' : 'key type'}.`,
        );
        return;
      }
    }
    const failure = await save({
      provider: form.provider,
      ...(form.model.trim() ? { model: form.model.trim() } : {}),
      // Endpoint and key type travel only with a new key (they are sealed with it).
      ...(typedKey
        ? { apiKey: typedKey, ...(baseUrl ? { baseUrl } : {}), authType: form.authType }
        : saved
          ? {}
          : { authType: form.authType }),
      ...(supportsReasoning(form.provider)
        ? { reasoningEffort: form.reasoningEffort === '' ? null : form.reasoningEffort }
        : {}),
    });
    if (failure) {
      setSaveError(failure);
      return;
    }
    reset();
  };

  return (
    <V2Dialog
      open={open}
      onOpenChange={next => {
        onOpenChange(next);
        if (!next) reset();
      }}
      title={
        form === null
          ? 'Agent keys'
          : editing
            ? `Edit ${label(form.provider)}`
            : `Connect ${label(form.provider)}`
      }
      description={
        form !== null
          ? `Use a ${label(form.provider)} account for this agent.`
          : isUserScope
            ? 'Your own provider keys, used when you talk to an agent.'
            : 'Provider keys this agent runs with.'
      }
      testId={isUserScope ? 'provider-keys-dialog' : 'agent-keys-dialog'}
      footer={
        form === null ? (
          <Button
            variant='ghost'
            onClick={() => onOpenChange(false)}
            className='h-auto rounded-xl px-3 py-2.5 text-[15px]'
            data-track-category='Claw Agents'
            data-track-name='Agent detail v2: done agent keys'
          >
            Done
          </Button>
        ) : (
          <>
            <Button
              variant='ghost'
              onClick={reset}
              disabled={saving}
              className='h-auto rounded-xl px-3 py-2.5 text-[15px]'
              data-track-category='Claw Agents'
              data-track-name='Agent detail v2: cancel agent key'
            >
              Cancel
            </Button>
            <Button
              onClick={() => void submit()}
              loading={saving}
              disabled={!canSubmit}
              className='h-auto rounded-xl bg-foreground px-3 py-2.5 text-[15px] text-background hover:bg-foreground/90'
              data-track-category='Claw Agents'
              data-track-name='Agent detail v2: save agent key'
            >
              Save
            </Button>
          </>
        )
      }
    >
      {form === null && (
        <p className='text-sm font-normal leading-5 text-muted-foreground'>
          Without a key here, everyone falls through to their own provider, or to Spaces.
        </p>
      )}

      {form === null && (
        <section className='flex w-full flex-col gap-3'>
          <span className={SECTION_LABEL}>Configured</span>

          {isLoading ? (
            <div className='flex flex-col gap-2'>
              <Skeleton className='h-11 w-full rounded-[10px]' />
              <Skeleton className='h-11 w-full rounded-[10px]' />
            </div>
          ) : configured.length === 0 ? (
            <p className='text-sm font-normal leading-5 text-muted-foreground'>
              {isUserScope ? 'No provider keys yet.' : 'No agent keys yet.'}
            </p>
          ) : (
            <div className='flex w-full flex-col gap-2'>
              {configured.map(entry => (
                <div
                  key={entry.provider}
                  className='flex min-h-11 w-full items-center gap-2 rounded-[10px] border-[0.8px] border-border bg-muted px-3 py-2'
                >
                  <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
                    <span className='truncate text-sm font-medium leading-5 text-foreground'>
                      {label(entry.provider)}
                    </span>
                    <span className='truncate text-xs font-normal leading-4 tracking-[-0.24px] text-muted-foreground'>
                      {health.byProvider.get(entry.provider)?.message ?? summarise(entry)}
                    </span>
                  </div>
                  {healthPill(
                    health.byProvider.get(entry.provider),
                    health.checking.has(entry.provider),
                  )}
                  {canManage && (
                    <>
                      <button
                        type='button'
                        onClick={() => {
                          setEditingProvider(entry.provider);
                          setForm(formFromCredential(entry));
                        }}
                        aria-label={`Edit ${label(entry.provider)} credential`}
                        data-track-category='Claw Agents'
                        data-track-name='Agent detail v2: edit agent key'
                        className={ICON_BUTTON}
                      >
                        <PencilEditLine className='size-4' aria-hidden />
                      </button>
                      <button
                        type='button'
                        onClick={() => void remove(entry.provider)}
                        disabled={removing}
                        aria-label={`Remove ${label(entry.provider)} credential`}
                        data-track-category='Claw Agents'
                        data-track-name='Agent detail v2: remove agent key'
                        className={ICON_BUTTON}
                      >
                        {removing ? (
                          <Loader2 className='size-4 animate-spin' aria-hidden />
                        ) : (
                          <MultipleCrossCancelDefault className='size-4' aria-hidden />
                        )}
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {canManage && form === null && available.length > 0 && (
        <section className='flex w-full flex-col gap-3'>
          <span className={SECTION_LABEL}>Add a key</span>
          <div className='flex flex-wrap items-start gap-2'>
            {available.map((provider: CredentialProvider) => (
              <button
                key={provider}
                type='button'
                onClick={() => {
                  setEditingProvider(null);
                  setForm({ ...EMPTY_CREDENTIAL_FORM, provider });
                }}
                data-track-category='Claw Agents'
                data-track-name='Agent detail v2: add agent key'
                className='flex h-7 shrink-0 items-center gap-1.5 overflow-hidden rounded-[10px] border-[0.8px] border-dashed border-border bg-card px-2 transition-colors hover:bg-muted/50'
              >
                <span className='max-w-[200px] truncate text-sm font-medium leading-5 text-foreground/80'>
                  {label(provider)}
                </span>
                <PlusDefault className='size-3 shrink-0 text-muted-foreground' aria-hidden />
              </button>
            ))}
          </div>
        </section>
      )}

      {form !== null && saveError && (
        <p className='text-sm font-normal leading-5 text-status-failure'>{saveError}</p>
      )}

      {form !== null && (
        <section className='flex w-full flex-col gap-3'>
          <CredentialFormFields
            form={form}
            onChange={setForm}
            editing={editing}
            scope={scope}
            onOauthConnected={() => {
              void queryClient.invalidateQueries({ queryKey: agentCredentialsKey(scope) });
              void queryClient.invalidateQueries({ queryKey: credentialHealthKey(scope) });
              void queryClient.invalidateQueries({ queryKey: ['claw-provider-models'] });
              if (singleProvider) {
                onOpenChange(false);
                return;
              }
              // The exchange already stored the bundle. Stay open in edit mode so
              // a model/base URL can follow — the backend allows that update
              // without an apiKey precisely because OAuth saved the credential.
              setEditingProvider(form.provider);
              setForm({ ...form, apiKey: '' });
            }}
          />
        </section>
      )}
    </V2Dialog>
  );
}

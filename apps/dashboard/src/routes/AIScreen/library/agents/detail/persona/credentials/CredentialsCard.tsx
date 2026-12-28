import { useMemo, useState, type ReactElement } from 'react';
import { ChevronBigDown } from '@xyne/icons';
import { Pill } from '../../../../shared/primitives/Pill';
import {
  DetailCard,
  DetailRow,
  DetailSection,
  DetailLockedNote,
  DetailValue,
  ReadOnlyBadge,
} from '../../../../shared/primitives/DetailPrimitives';
import { AgentKeysDialog } from './AgentKeysDialog';
import type { CredentialAgent } from './agentCredentialsService';
import { agentCredentialScope } from './credentialScope';
import { useAgentCredentials } from './useAgentCredentials';
import { useCredentialHealth } from './useCredentialHealth';
import { Button } from '@/components/ui/Button';

interface CredentialsCardProps {
  agent: CredentialAgent;
  canRead: boolean;
  canManage: boolean;
}

export function CredentialsCard({ agent, canRead, canManage }: CredentialsCardProps): ReactElement {
  const [keysOpen, setKeysOpen] = useState(false);
  const { id, slug } = agent;
  const scope = useMemo(() => agentCredentialScope({ id, slug }), [id, slug]);
  const { data: credentials } = useAgentCredentials(scope, canRead);

  const configuredEntries = (credentials ?? []).filter(entry => entry.configured);
  const configured = configuredEntries.length;
  const health = useCredentialHealth(
    scope,
    configuredEntries.map(entry => entry.provider),
    canRead,
  );
  const broken = configuredEntries.filter(
    entry => health.byProvider.get(entry.provider)?.status === 'invalid',
  ).length;

  return (
    <DetailSection
      label='Credentials'
      info='Which keys this agent calls providers with'
      {...(canManage ? {} : { trailing: <ReadOnlyBadge /> })}
    >
      <DetailCard>
        {!canManage && (
          <DetailLockedNote>
            {canRead
              ? 'Only the owner or an admin can add or remove agent keys.'
              : 'Only the owner or an admin can view and change agent keys.'}
          </DetailLockedNote>
        )}
        <DetailRow title='Spaces' hint='Platform default no key required'>
          <Pill tone='success'>Always Available</Pill>
        </DetailRow>
        <DetailRow
          title='Agent keys'
          hint='Everyone falls through to their own provider, or to Spaces'
          last
        >
          {canRead ? (
            <Button
              size='lg'
              variant='outline'
              type='button'
              onClick={() => setKeysOpen(true)}
              data-track-category='Claw Agents'
              data-track-name='Agent detail v2: open agent keys'
              className='flex shrink-0 items-center gap-2'
            >
              {broken > 0
                ? `${broken} need${broken === 1 ? 's' : ''} attention`
                : configured > 0
                  ? `${configured} configured`
                  : 'Configure'}
              <ChevronBigDown className='size-4 shrink-0 text-muted-foreground' aria-hidden />
            </Button>
          ) : (
            <DetailValue>—</DetailValue>
          )}
        </DetailRow>
      </DetailCard>

      <AgentKeysDialog
        open={keysOpen}
        onOpenChange={setKeysOpen}
        scope={scope}
        canManage={canManage}
      />
    </DetailSection>
  );
}

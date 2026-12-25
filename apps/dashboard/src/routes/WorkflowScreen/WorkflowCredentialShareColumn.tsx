import { useState, type ReactElement } from 'react';
import type { CredentialAttributesDisplayProps } from '@xyne/workflow-ui';
import { Globe, Users } from 'lucide-react';
import WorkflowCredentialHostsDialog from './WorkflowCredentialHostsDialog';
import WorkflowShareDialog from './WorkflowShareDialog';

// The `credentialAttributesDisplay` slot of @xyne/workflow-ui: the host's own column in the
// credential list. workflow-ui has no share slot for credentials, so this column is where a
// credential is shared: a "Share" button that opens WorkflowShareDialog for it, and a "Hosts"
// button for where its secret may be sent (WorkflowCredentialHostsDialog). (workflow-ui's own
// "Access" button is the credential's workflow allow-list: which workflows may use it.)
//
// The slot is not told what the caller may do with the credential, so the buttons are there for
// every credential they can see; each dialog asks the server and is read-only without the right
// (credential:manage, backend api/workflows-v2/sharing.controller.ts).

const REVOKED = 'REVOKED';

const BUTTON_CLASS_NAME =
  'inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-[12px] font-medium text-foreground transition hover:bg-secondary disabled:cursor-not-allowed disabled:text-muted-foreground/50 disabled:hover:bg-background';

const ShareCell = ({ name, revoked }: { name: string; revoked: boolean }): ReactElement => {
  const [open, setOpen] = useState(false);
  const [hostsOpen, setHostsOpen] = useState(false);
  return (
    <td className='px-4 py-4'>
      <div className='flex justify-center gap-2'>
        <button
          type='button'
          disabled={revoked}
          title={
            revoked
              ? 'A revoked credential cannot be shared'
              : 'Which people can use this credential'
          }
          onClick={() => setOpen(true)}
          className={BUTTON_CLASS_NAME}
          data-track-category='Workflows'
          data-track-name='WORKFLOW_CREDENTIAL_SHARE_OPEN'
        >
          <Users className='h-3.5 w-3.5' strokeWidth={1.75} />
          Share
        </button>
        <button
          type='button'
          title='Where this credential may be sent'
          onClick={() => setHostsOpen(true)}
          className={BUTTON_CLASS_NAME}
          data-track-category='Workflows'
          data-track-name='WORKFLOW_CREDENTIAL_HOSTS_OPEN'
        >
          <Globe className='h-3.5 w-3.5' strokeWidth={1.75} />
          Hosts
        </button>
      </div>
      {hostsOpen ? (
        <WorkflowCredentialHostsDialog name={name} onClose={() => setHostsOpen(false)} />
      ) : null}
      {open ? (
        <WorkflowShareDialog
          resourceType='credential'
          resourceId={name}
          resourceName={name}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </td>
  );
};

const WorkflowCredentialShareColumn = (props: CredentialAttributesDisplayProps): ReactElement =>
  props.mode === 'header' ? (
    <th className='px-4 py-3.5 text-center'>Sharing</th>
  ) : (
    <ShareCell name={props.summary.name} revoked={props.summary.status === REVOKED} />
  );

export default WorkflowCredentialShareColumn;

import { FormEvent, ReactElement, useState } from 'react';
import { WorkspaceRole } from '@xyne/shared';
import { toast } from 'sonner';
import Dialog from '../ui/Dialog';
import { SegmentedToggle } from '../ui/SegmentedToggle/SegmentedToggle';
import { useAuth } from '../../hooks/useAuth';
import { getInviteButtonLabel, useBulkInvite } from '../../hooks/useBulkInvite';
import { InviteEmailField } from '../ui/InviteEmailField/InviteEmailField';

interface WorkspaceInviteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string | undefined;
}

interface EmailInviteFormProps {
  workspaceId: string | undefined;
  onDone: () => void;
}

const EmailInviteForm = ({ workspaceId, onDone }: EmailInviteFormProps): ReactElement => {
  const { user } = useAuth();
  const canChooseRole = user?.role === WorkspaceRole.ADMIN || user?.role === WorkspaceRole.OWNER;
  const invite = useBulkInvite({ workspaceId, enabled: canChooseRole });
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>(WorkspaceRole.MEMBER);

  const handleInvite = async (event?: FormEvent<HTMLFormElement>): Promise<void> => {
    event?.preventDefault();

    if (!workspaceId) {
      toast.error('No workspace selected');
      return;
    }

    if (invite.isFinished && !invite.draft.trim()) {
      onDone();
      return;
    }

    await invite.submit(inviteRole);
  };

  return (
    <form onSubmit={event => void handleInvite(event)} className='space-y-3'>
      <label
        htmlFor='workspace-invite-emails'
        className='block text-[15px] font-medium leading-none text-muted-foreground'
      >
        Invite via Email
      </label>
      <InviteEmailField
        invite={invite}
        inputId='workspace-invite-emails'
        hintId='workspace-invite-hint'
        trackCategory='WorkspaceInviteDialog'
        onSubmit={() => void handleInvite()}
      />
      <div className='flex items-center justify-between gap-3 pt-1'>
        {canChooseRole ? (
          <div className='flex items-center gap-2 text-[13px] font-medium text-muted-foreground'>
            <span>Invite as</span>
            <SegmentedToggle
              options={[
                {
                  value: WorkspaceRole.MEMBER,
                  label: 'Member',
                  title: 'Members can chat, join channels and work on tickets and canvases',
                },
                {
                  value: WorkspaceRole.ADMIN,
                  label: 'Admin',
                  title: 'Admins can also manage members, invitations and workspace settings',
                },
              ]}
              value={inviteRole}
              onChange={setInviteRole}
              tone='primary'
              trackCategory='WorkspaceInviteDialog'
              trackPrefix='InviteRole'
            />
          </div>
        ) : (
          <span />
        )}
        <button
          type='submit'
          data-ph-capture-attribute-track-id='invite_workspace_member'
          disabled={invite.isInviting}
          className='h-10 shrink-0 rounded-[12px] bg-[#ff6368] px-5 text-[15px] font-semibold text-white tabular-nums transition-[background-color,transform] duration-150 hover:bg-[#f2555b] active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-70'
          data-track-category='WorkspaceInviteDialog'
          data-track-name='InviteByEmail'
        >
          {getInviteButtonLabel(invite, invite.isFinished ? 'Done' : 'Invite')}
        </button>
      </div>
    </form>
  );
};

export const WorkspaceInviteDialog = ({
  open,
  onOpenChange,
  workspaceId,
}: WorkspaceInviteDialogProps): ReactElement => {
  const handleOpenChange = (nextOpen: boolean): void => {
    onOpenChange(nextOpen);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      title='Invite people to Workspace'
      description='Invite people by email.'
      className='max-w-[460px] rounded-[18px] border border-border/70 bg-background p-0 shadow-2xl'
      testId='workspace-invite-dialog'
    >
      <div className='px-5 pb-5 pt-4'>
        <div className='mb-7 flex items-start justify-between gap-4'>
          <h2 className='text-[20px] font-semibold leading-tight tracking-normal text-foreground'>
            Invite people to Workspace
          </h2>
          <button
            type='button'
            aria-label='Close invite dialog'
            onClick={() => handleOpenChange(false)}
            className='-mr-1 flex size-6 items-center justify-center rounded-md text-[30px] font-light leading-none text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
            data-track-category='WorkspaceInviteDialog'
            data-track-name='Close'
          >
            &times;
          </button>
        </div>

        <EmailInviteForm workspaceId={workspaceId} onDone={() => handleOpenChange(false)} />
      </div>
    </Dialog>
  );
};

export default WorkspaceInviteDialog;

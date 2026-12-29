import type { ReactElement } from 'react';
import { WorkflowApp, WorkflowUIProvider } from '@xyne/workflow-ui';
import { toast } from 'sonner';
import { workflowClient } from '../../lib/workflowClient';
import { queryClient } from '../../services/clients/queryClient';
import { useWorkflowRouting } from './useWorkflowRouting';
import WorkflowAssigneePicker from './WorkflowAssigneePicker';
import WorkflowCredentialShareColumn from './WorkflowCredentialShareColumn';
import WorkflowShareDialog from './WorkflowShareDialog';

const notify = (kind: 'success' | 'error', message: string): void => {
  if (kind === 'success') toast.success(message);
  else toast.error(message);
};

/** Host UI that workflow-ui renders in its named slots. Module-level, so the provider sees one stable object. */
const WORKFLOW_SLOTS = {
  shareResource: WorkflowShareDialog,
  assigneePicker: WorkflowAssigneePicker,
  credentialAttributesDisplay: WorkflowCredentialShareColumn,
};

const WorkflowScreen = (): ReactElement => {
  const { path, search, navigate } = useWorkflowRouting();

  return (
    <div className='h-full overflow-hidden rounded-2xl border border-border bg-background'>
      <WorkflowUIProvider
        client={workflowClient}
        queryClient={queryClient}
        slots={WORKFLOW_SLOTS}
        className='h-full'
      >
        <WorkflowApp
          className='xyne-workflow-ui h-full'
          path={path}
          search={search}
          onNavigate={navigate}
          onToast={notify}
          templates
        />
      </WorkflowUIProvider>
    </div>
  );
};

export default WorkflowScreen;

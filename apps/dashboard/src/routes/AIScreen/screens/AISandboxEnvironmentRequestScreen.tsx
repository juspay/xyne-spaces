import { type ReactElement } from 'react';
import { AIShell } from '../../../components/AIScreen/AIShell';
import { SandboxEnvironmentRequestPage } from '../environments/SandboxEnvironmentRequestForm';
import { useAIChatHandoff } from '../useAIChatHandoff';

const AISandboxEnvironmentRequestScreen = (): ReactElement => {
  const { onCreateChat, onSelectSession } = useAIChatHandoff();

  return (
    <AIShell onCreateChat={onCreateChat} onSelectSession={onSelectSession}>
      <main
        data-id='ai-sandbox-environment-request-view'
        className='relative flex h-full flex-1 flex-col overflow-hidden'
      >
        <SandboxEnvironmentRequestPage />
      </main>
    </AIShell>
  );
};

export default AISandboxEnvironmentRequestScreen;

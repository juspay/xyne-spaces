import { Suspense, type ReactElement } from 'react';
import { Outlet } from 'react-router-dom';
import { AIShell } from '../../components/AIScreen/AIShell';
import { Skeleton } from '../../components/ui/Skeleton';
import { useAIChatHandoff } from './useAIChatHandoff';

const AISectionLayout = (): ReactElement => {
  const { onCreateChat, onSelectSession } = useAIChatHandoff();

  return (
    <AIShell onCreateChat={onCreateChat} onSelectSession={onSelectSession}>
      <div className='relative min-h-0 flex-1 overflow-auto no-scrollbar'>
        <Suspense
          fallback={
            <div className='mx-auto w-full max-w-5xl space-y-4 px-6 pt-4'>
              <Skeleton className='h-6 w-40' />
              <Skeleton className='h-48 w-full' />
            </div>
          }
        >
          <Outlet />
        </Suspense>
      </div>
    </AIShell>
  );
};

export default AISectionLayout;

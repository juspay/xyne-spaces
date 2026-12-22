import type { ReactElement } from 'react';
import AppNavigator from '../../components/AppNavigator/AppNavigator';

export default function OatsScreen(): ReactElement {
  return (
    <div className='relative flex h-full w-full flex-col overflow-hidden bg-background shadow-md md:rounded-2xl'>
      <div className='hidden h-[52px] md:block'>
        <AppNavigator />
      </div>
      <h1 className='px-6 py-4 text-3xl font-semibold text-foreground'>Oats (without LiveKit)</h1>
    </div>
  );
}

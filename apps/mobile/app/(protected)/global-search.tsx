import { lazy, Suspense, type ReactElement } from 'react';

import { GlobalSearchScreen } from '@/src/features/global-search';
import { useSearchUi } from '@/src/features/search/flag';

// Loaded only when the redesign is on, so a classic start never evaluates it.
const RedesignedSearchScreen = lazy(() =>
  import('@/src/features/search/components/search-screen').then(m => ({
    default: m.SearchScreen,
  })),
);

export default function GlobalSearchRoute(): ReactElement {
  const searchUi = useSearchUi();
  if (searchUi) {
    return (
      <Suspense fallback={null}>
        <RedesignedSearchScreen />
      </Suspense>
    );
  }
  return <GlobalSearchScreen />;
}

import {
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from 'react';
import { UNSAFE_DataRouterContext, useLocation } from 'react-router-dom';

const SHOW_AFTER_MS = 150;

export function RouteLoadingBar(): ReactElement | null {
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const shownKey = useLocation().key;
  const subscribe = useCallback(
    (onChange: () => void): (() => void) => router?.subscribe(onChange) ?? ((): void => undefined),
    [router],
  );
  const targetKey = useSyncExternalStore(subscribe, () => router?.state.location.key ?? shownKey);
  const pending = targetKey !== shownKey;
  const [slowKey, setSlowKey] = useState<string | null>(null);

  useEffect(() => {
    if (!pending) return undefined;
    const timer = setTimeout(() => setSlowKey(targetKey), SHOW_AFTER_MS);
    return (): void => clearTimeout(timer);
  }, [pending, targetKey]);

  if (!pending || slowKey !== targetKey) return null;
  return (
    <div
      role='progressbar'
      aria-label='Loading page'
      className='pointer-events-none fixed inset-x-0 top-0 z-9999 h-0.5 overflow-hidden'
    >
      <span className='absolute inset-y-0 w-1/3 -translate-x-1/2 bg-primary animate-[railTravel_1.1s_ease-in-out_infinite] motion-reduce:hidden' />
    </div>
  );
}

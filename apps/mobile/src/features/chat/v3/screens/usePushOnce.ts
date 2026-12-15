import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef } from 'react';

/**
 * v2 `messageNavigationPendingRef`: a fast second tap can land before the router commits the first
 * push, so one push runs until this screen is focused again.
 */
export const usePushOnce = (): ((href: Href) => void) => {
  const router = useRouter();
  const pendingRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      pendingRef.current = false;
    }, []),
  );
  return useCallback(
    (href: Href): void => {
      if (pendingRef.current) {
        return;
      }
      pendingRef.current = true;
      router.push(href);
    },
    [router],
  );
};

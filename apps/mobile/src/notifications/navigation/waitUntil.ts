/**
 * Resolves once `isDone()` holds after a change `subscribe` reports, or after `ms`, whichever is
 * first. A state already done resolves at once.
 */
export function waitUntil(
  isDone: () => boolean,
  subscribe: (listener: () => void) => () => void,
  ms: number,
): Promise<void> {
  return new Promise(resolve => {
    if (isDone()) {
      resolve();
      return;
    }
    let unsubscribe = (): void => undefined;
    const done = (): void => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(done, ms);
    unsubscribe = subscribe(() => {
      if (isDone()) done();
    });
  });
}

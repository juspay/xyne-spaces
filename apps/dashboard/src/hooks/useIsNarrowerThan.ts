import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

export const useIsNarrowerThan = (
  ref: RefObject<HTMLElement | null>,
  threshold: number,
): boolean => {
  const [isNarrower, setIsNarrower] = useState(true);
  const observed = useRef<{ element: HTMLElement | null; threshold: number } | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (observed.current?.element === element && observed.current.threshold === threshold) return;
    observed.current = { element, threshold };
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!element) return;
    const update = (): void => setIsNarrower(element.getBoundingClientRect().width < threshold);
    update();
    observerRef.current = new ResizeObserver(update);
    observerRef.current.observe(element);
  });

  useEffect(
    () => (): void => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      observed.current = null;
    },
    [],
  );

  return isNarrower;
};

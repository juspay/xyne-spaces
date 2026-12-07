import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

type Measurement = { key: unknown; isNarrower: boolean };

type Observed = { element: HTMLElement | null; threshold: number; key: unknown };

export const useIsNarrowerThan = (
  ref: RefObject<HTMLElement | null>,
  threshold: number,
  measureKey?: unknown,
): { isNarrower: boolean; isMeasured: boolean } => {
  const [measurement, setMeasurement] = useState<Measurement | null>(null);
  const observed = useRef<Observed | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    const current = observed.current;
    if (
      current?.element === element &&
      current.threshold === threshold &&
      Object.is(current.key, measureKey)
    ) {
      return;
    }
    observed.current = { element, threshold, key: measureKey };
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!element) return;
    observerRef.current = new ResizeObserver(() => {
      const isNarrower = element.getBoundingClientRect().width < threshold;
      setMeasurement(previous =>
        previous && Object.is(previous.key, measureKey) && previous.isNarrower === isNarrower
          ? previous
          : { key: measureKey, isNarrower },
      );
    });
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

  return {
    isNarrower: measurement?.isNarrower ?? true,
    isMeasured: measurement !== null && Object.is(measurement.key, measureKey),
  };
};

import { useState } from 'react';

export function usePlanStepsFold(isDone: boolean): { open: boolean; toggle: () => void } {
  const [open, setOpen] = useState(!isDone);
  const [touched, setTouched] = useState(false);
  const [wasDone, setWasDone] = useState(isDone);

  if (wasDone !== isDone) {
    setWasDone(isDone);
    if (isDone && !touched) {
      setOpen(false);
    }
  }

  const toggle = (): void => {
    setTouched(true);
    setOpen(current => !current);
  };

  return { open, toggle };
}

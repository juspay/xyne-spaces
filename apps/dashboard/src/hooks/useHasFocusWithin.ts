import { useEffect, useState, type RefObject } from 'react';

export const useHasFocusWithin = (ref: RefObject<HTMLElement | null>): boolean => {
  const [hasFocus, setHasFocus] = useState(false);

  useEffect(() => {
    let frame = 0;
    const update = (): void => {
      setHasFocus(Boolean(ref.current?.contains(document.activeElement)));
    };
    const updateAfterFocusMoves = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', updateAfterFocusMoves);
    update();
    return (): void => {
      cancelAnimationFrame(frame);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', updateAfterFocusMoves);
    };
  }, [ref]);

  return hasFocus;
};

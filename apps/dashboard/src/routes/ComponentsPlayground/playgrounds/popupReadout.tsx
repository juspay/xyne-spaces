import { ReactElement, useEffect, useState } from 'react';
import { px } from '../foundations/live';

/** Reads an open popup's size and corner radius by selector, every 300ms. Empty until something matches. */
export const usePopupReadout = (selector: string): string | null => {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    const id = setInterval((): void => {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) {
        setText(null);
        return;
      }
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      setText(
        `${px(r.width)} × ${px(r.height)} · corner ${px(cs.borderTopLeftRadius)} · pad ${px(cs.paddingTop)}`,
      );
    }, 300);
    return (): void => clearInterval(id);
  }, [selector]);
  return text;
};

export const Readout = ({ value }: { value: string | null }): ReactElement => (
  <span className='font-mono text-[11px] text-muted-foreground'>{value ?? 'closed'}</span>
);

import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { cn } from '../../utils/classNames';

const MORPH_EASE = [0.19, 1, 0.22, 1] as const;
const MORPH_SECONDS = 0.32;
const EXIT_SECONDS = 0.1;

export interface MorphToken {
  id: string;
  text: string;
}

export function morphTokens(text: string): MorphToken[] {
  const parts = /\s/.test(text) ? text.split(/(\s+)/).filter(Boolean) : [...text];
  const seen = new Map<string, number>();
  return parts.map((part, index) => {
    const base = /^\s+$/.test(part) ? 'space' : part;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { id: base === 'space' || count > 0 ? `${base}-${index}` : base, text: part };
  });
}

export function TextMorph({ text, className }: { text: string; className?: string }): ReactElement {
  const reduceMotion = useReducedMotion();
  const measureRef = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  const transition = reduceMotion ? { duration: 0 } : { duration: MORPH_SECONDS, ease: MORPH_EASE };

  useLayoutEffect(() => {
    const node = measureRef.current;
    if (node) setWidth(node.getBoundingClientRect().width);
  }, [text]);

  return (
    <motion.span
      className={cn('relative inline-flex whitespace-pre', className)}
      initial={false}
      animate={width === null ? {} : { width }}
      transition={transition}
    >
      <span ref={measureRef} aria-hidden className='invisible absolute whitespace-pre'>
        {text}
      </span>
      <span className='sr-only'>{text}</span>
      <AnimatePresence mode='popLayout' initial={false}>
        {morphTokens(text).map(token => (
          <motion.span
            key={token.id}
            aria-hidden
            layout='position'
            className='inline-block whitespace-pre'
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{
              opacity: 0,
              transition: reduceMotion ? { duration: 0 } : { duration: EXIT_SECONDS },
            }}
            transition={transition}
          >
            {token.text}
          </motion.span>
        ))}
      </AnimatePresence>
    </motion.span>
  );
}

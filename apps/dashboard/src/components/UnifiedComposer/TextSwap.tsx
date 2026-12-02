import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { cn } from '../../utils/classNames';

const ENTER_EASE = [0.22, 1, 0.36, 1] as const;
const WIDTH_EASE = [0.32, 0.72, 0, 1] as const;

export function TextSwap({ text, className }: { text: string; className?: string }): ReactElement {
  const reduceMotion = useReducedMotion();
  const measureRef = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    const node = measureRef.current;
    if (node) setWidth(node.getBoundingClientRect().width);
  }, [text]);

  return (
    <motion.span
      className={cn('relative inline-flex whitespace-pre', className)}
      initial={false}
      animate={width === null ? {} : { width }}
      transition={reduceMotion ? { duration: 0 } : { duration: 0.32, ease: WIDTH_EASE }}
    >
      <span ref={measureRef} aria-hidden className='invisible absolute whitespace-pre'>
        {text}
      </span>
      <span className='sr-only'>{text}</span>
      <AnimatePresence mode='popLayout' initial={false}>
        <motion.span
          key={text}
          aria-hidden
          className='inline-block whitespace-pre'
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{
            opacity: 1,
            scale: 1,
            transition: reduceMotion ? { duration: 0 } : { duration: 0.2, ease: ENTER_EASE },
          }}
          exit={{
            opacity: 0,
            transition: reduceMotion ? { duration: 0 } : { duration: 0.12, ease: 'easeOut' },
          }}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </motion.span>
  );
}

import { useEffect, useRef, useState } from 'react';

/**
 * How many rows a list draws. Its rows are in the screen's own scroll, not a
 * list of their own, so a long one grows a batch at a time: each time the
 * screen nears its end (`endToken` moves on).
 */
export function usePageLimit(step: number, endToken: number): number {
  const [limit, setLimit] = useState(step);
  const seen = useRef(endToken);

  useEffect(() => {
    if (endToken === seen.current) return;
    seen.current = endToken;
    setLimit(current => current + step);
  }, [endToken, step]);

  return limit;
}

/** What a list screen hands its list: the conversation, and when to draw more. */
export type ListPageProps = {
  channelId: string;
  /** Moves on each time the screen nears its end. */
  endToken: number;
};

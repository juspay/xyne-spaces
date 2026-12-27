/**
 * The person's word before an agent acts (clicks, types, presses a key) on a page in their
 * browser, where they may be signed in. Asked once per run and site; reading is not asked about.
 */
export interface PageActionRequest {
  key: string;
  /** The site's origin, as shown to the person. */
  site: string;
}

type Answer = 'allowed' | 'declined' | 'waiting';

/** How long a call waits for the answer: well inside the server's deadline for it, so it still gets a result. */
const WAIT_MS = 6_000;
/** An unanswered question goes away; the next call asks again. */
const ASK_MS = 2 * 60_000;

const answers = new Map<string, 'allowed' | 'declined'>();
let asking: readonly PageActionRequest[] = [];
const listeners = new Set<() => void>();

function setAsking(next: readonly PageActionRequest[]): void {
  asking = next;
  listeners.forEach(listener => listener());
}

const drop = (key: string): void => setAsking(asking.filter(request => request.key !== key));

/** What is being asked now, oldest first (a store for useSyncExternalStore). */
export const pageActionRequests = (): readonly PageActionRequest[] => asking;

export function subscribeToPageActionRequests(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `runId` ended: an answer to what it asked would do nothing. */
export function dropPageActionRequests(runId: string): void {
  const left = asking.filter(request => !request.key.startsWith(`${runId}|`));
  if (left.length < asking.length) setAsking(left);
}

export function answerPageAction(key: string, allow: boolean): void {
  answers.set(key, allow ? 'allowed' : 'declined');
  drop(key);
}

/** Whether `runId` may act on `site`: the answer given, or the one given while this waits. */
export function mayActOnPage(runId: string, site: string): Promise<Answer> {
  const key = `${runId}|${site}`;
  const known = answers.get(key);
  if (known) return Promise.resolve(known);
  if (!asking.some(request => request.key === key)) {
    setAsking([...asking, { key, site }]);
    setTimeout(() => drop(key), ASK_MS);
  }
  return new Promise(resolve => {
    const finish = (): void => {
      const answer = answers.get(key);
      if (!answer) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(answer);
    };
    const unsubscribe = subscribeToPageActionRequests(finish);
    const timer = setTimeout(() => {
      unsubscribe();
      resolve('waiting');
    }, WAIT_MS);
  });
}

import { useSyncExternalStore } from 'react';

interface CaptureJob {
  cardId: string;
  versionKey: string;
}

let queue: readonly CaptureJob[] = [];
const finished = new Set<string>();
const listeners = new Set<() => void>();

const notify = (): void => {
  listeners.forEach(listener => listener());
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
};

export const captureKeyOf = (appId: string, versionId: string): string => `${appId}:${versionId}`;

export function requestThreadAppCapture(cardId: string, versionKey: string): void {
  if (finished.has(versionKey) || queue.some(job => job.versionKey === versionKey)) return;
  queue = [...queue, { cardId, versionKey }];
  notify();
}

export function finishThreadAppCapture(versionKey: string): void {
  finished.add(versionKey);
  const next = queue.filter(job => job.versionKey !== versionKey);
  if (next.length === queue.length) return;
  queue = next;
  notify();
}

export function withdrawThreadAppCapture(cardId: string): void {
  const next = queue.filter(job => job.cardId !== cardId);
  if (next.length === queue.length) return;
  queue = next;
  notify();
}

export function resetThreadAppCaptures(): void {
  queue = [];
  finished.clear();
  notify();
}

export const useThreadAppCaptureTurn = (cardId: string): boolean =>
  useSyncExternalStore(subscribe, () => queue[0]?.cardId === cardId);

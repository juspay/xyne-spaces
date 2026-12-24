import type { MutableRefObject } from 'react';

export type ActionGateRef = MutableRefObject<boolean>;

export const ACTION_GATE_MESSAGE = 'Click the app to start using it.';

const SDK_READ_POSTS = new Set([
  '/api/sdk/v3/query',
  '/api/sdk/v3/channels/check-duplicate',
  '/api/sdk/v3/channels-desk/tickets',
  '/api/sdk/v3/channels/member-counts',
]);

export const actionsAllowed = (gate: ActionGateRef | undefined): boolean => gate?.current ?? true;

export const isReadRequest = (method: string, pathname: string): boolean => {
  const verb = method.toUpperCase();
  if (verb === 'GET' || verb === 'HEAD' || verb === 'OPTIONS') return true;
  return verb === 'POST' && SDK_READ_POSTS.has(pathname.replace(/\/+$/, ''));
};

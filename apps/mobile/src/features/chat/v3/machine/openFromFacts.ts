import type { OpenIntent } from '../intent/openIntent.types';
import type { OpenFailure } from '../types/openFailure';
import type { DataFacts, LandingTarget, OpenState } from './openState';

export const asError = (intent: OpenIntent | null, failure: OpenFailure): OpenState => ({
  status: 'error',
  intent,
  failure,
});

export const placingOf = (
  intent: OpenIntent,
  target: LandingTarget,
  previous: OpenState,
  now: number,
): OpenState => ({
  status: 'placing',
  intent,
  target,
  startedAt: previous.status === 'placing' ? previous.startedAt : now,
});

export const loadingOf = (
  intent: OpenIntent,
  target: LandingTarget,
  previous: OpenState,
  now: number,
): OpenState => ({
  status: 'loading',
  intent,
  target,
  startedAt: previous.status === 'loading' ? previous.startedAt : now,
});

const readyOf = (intent: OpenIntent, target: LandingTarget): OpenState => ({
  status: 'ready',
  intent,
  target,
});

const lockedTarget = (state: OpenState, fallback: LandingTarget): LandingTarget =>
  state.status === 'loading' || state.status === 'placing' || state.status === 'ready'
    ? state.target
    : fallback;

/** A pending unread target takes its decision once; a decided one never changes. */
const settledTarget = (target: LandingTarget, facts: DataFacts): LandingTarget => {
  if (
    target.kind !== 'unread' ||
    target.placement !== 'pending' ||
    facts.unreadPlacement === 'pending'
  ) {
    return target;
  }
  return facts.unreadPlacement === 'divider'
    ? { ...target, placement: 'divider' }
    : { kind: 'tail' };
};

export const fromFacts = (
  intent: OpenIntent,
  facts: DataFacts,
  now: number,
  previous: OpenState,
  fallback: LandingTarget,
): OpenState => {
  const target = settledTarget(lockedTarget(previous, fallback), facts);
  if (target.kind === 'unread' && target.placement === 'pending') {
    return loadingOf(intent, target, previous, now);
  }
  if (facts.liveLoadFailed) {
    const canLand = facts.hasPaintableRows && (target.kind !== 'anchor' || facts.containsTarget);
    if (!canLand) {
      return asError(intent, { reason: 'live-error' });
    }
  }
  if (
    target.kind === 'anchor' &&
    facts.isInitialLoadComplete &&
    facts.expansionExhausted &&
    facts.liveIsAuthoritative &&
    !facts.containsTarget
  ) {
    return asError(intent, { reason: 'anchor-unreachable' });
  }
  if (target.kind === 'anchor' && !facts.containsTarget) {
    return loadingOf(intent, target, previous, now);
  }
  if (!facts.hasPaintableRows) {
    if (facts.isInitialLoadComplete) {
      return readyOf(intent, target);
    }
    return loadingOf(intent, target, previous, now);
  }
  return placingOf(intent, target, previous, now);
};

export const hunt = (intent: OpenIntent, target: LandingTarget, now: number): OpenState => ({
  status: 'loading',
  intent,
  target,
  startedAt: now,
});

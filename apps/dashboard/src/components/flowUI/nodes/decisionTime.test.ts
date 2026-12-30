import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDecisionTime, withDecisionTime } from './cardPrimitives';

const NOW = new Date('2026-12-22T12:00:00Z');
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
const MINUTE = 60_000;

describe('formatDecisionTime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns null for a missing or invalid time', () => {
    expect(formatDecisionTime()).toBeNull();
    expect(formatDecisionTime('not a date')).toBeNull();
  });

  it('is relative within the first day', () => {
    expect(formatDecisionTime(ago(20_000))).toBe('just now');
    expect(formatDecisionTime(ago(MINUTE))).toBe('1 min ago');
    expect(formatDecisionTime(ago(5 * MINUTE))).toBe('5 mins ago');
    expect(formatDecisionTime(ago(60 * MINUTE))).toBe('1 hr ago');
    expect(formatDecisionTime(ago(23 * 60 * MINUTE))).toBe('23 hrs ago');
  });

  it('is absolute after a day and for a time in the future', () => {
    const old = ago(25 * 60 * MINUTE);
    const expected = new Date(old).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
    expect(formatDecisionTime(old)).toBe(expected);
    expect(formatDecisionTime(ago(-5 * MINUTE))).not.toMatch(/ago|just now/);
  });

  it('adds the time to an audit label only when there is one', () => {
    expect(withDecisionTime('Approved by Ana', ago(5 * MINUTE))).toBe(
      'Approved by Ana · 5 mins ago',
    );
    expect(withDecisionTime('Approved by Ana')).toBe('Approved by Ana');
  });
});

import { describe, expect, it } from 'vitest';
import { looksLikePersonalIdentifier } from './storage';

describe('looksLikePersonalIdentifier', () => {
  it.each([
    'ravi.kumar@example.com',
    'ravi@okhdfc',
    'call 9876543210',
    '+91 9876543210',
    '1234 5678 9012',
    '4111 1111 1111 1111',
    'pan ABCDE1234F',
  ])('does not keep %s', text => {
    expect(looksLikePersonalIdentifier(text)).toBe(true);
  });
  it.each(['@ravi refund', 'order 12345678', 'ticket 123456789', 'XYN-10432', 'refund status'])(
    'keeps %s',
    text => {
      expect(looksLikePersonalIdentifier(text)).toBe(false);
    },
  );
});

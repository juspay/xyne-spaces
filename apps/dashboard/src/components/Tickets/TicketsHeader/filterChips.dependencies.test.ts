// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildFilterChips, getFilterFields } from './filterChips';
import type { FilterChipNames, FilterPickerContext } from './TicketsHeader.types';

const ctx = {} as FilterPickerContext;
const names = {
  userNamesById: new Map(),
  userGroupNamesById: new Map(),
  channelNamesById: new Map(),
} as unknown as FilterChipNames;
const options = { hideAssigneeFilter: false, showFlagFilters: false, dynamicFields: [] };

describe('dependencies filter field', () => {
  it('is offered near the top of the menu, and only when the screen supports it', () => {
    const on = getFilterFields({}, ctx, { ...options, showDependencies: true });
    expect(on.findIndex(f => f.id === 'dependencies')).toBeLessThan(5);
    const off = getFilterFields({}, ctx, options);
    expect(off.some(f => f.id === 'dependencies')).toBe(false);
  });

  it('shows as a chip with the match count once chosen', () => {
    const fields = getFilterFields({}, ctx, { ...options, showDependencies: true });
    const chips = buildFilterChips(fields, {}, names, false, {
      value: 'BLOCKING_OTHERS',
      onChange: () => undefined,
      matchCount: 3,
      truncated: false,
    });
    expect(chips.find(c => c.id === 'dependencies')?.value).toBe('Blocking others · 3');
  });
});

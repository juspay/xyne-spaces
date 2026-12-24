// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { isClickFromPortal } from './ThreadList.utils';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('isClickFromPortal', () => {
  it('is false for a click on an element inside the list', () => {
    const list = document.createElement('div');
    const row = document.createElement('p');
    list.append(row);
    document.body.append(list);
    expect(isClickFromPortal(list, row)).toBe(false);
    expect(isClickFromPortal(list, list)).toBe(false);
  });

  it('is true for a click inside a popup portalled outside the list', () => {
    const list = document.createElement('div');
    const popup = document.createElement('div');
    const inner = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    popup.append(inner);
    document.body.append(list, popup);
    expect(isClickFromPortal(list, popup)).toBe(true);
    expect(isClickFromPortal(list, inner)).toBe(true);
  });

  it('is false for a non-node target', () => {
    const list = document.createElement('div');
    expect(isClickFromPortal(list, null)).toBe(false);
  });
});

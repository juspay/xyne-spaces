// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { usePlanStepsFold } from './usePlanStepsFold';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let latest: ReturnType<typeof usePlanStepsFold>;

function Probe({ isDone }: { isDone: boolean }): null {
  latest = usePlanStepsFold(isDone);
  return null;
}

const render = (isDone: boolean): void => {
  act(() => root.render(<Probe isDone={isDone} />));
};

beforeEach(() => {
  container = document.createElement('div');
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
});

it('starts open while the plan runs and folds when it finishes', () => {
  render(false);
  expect(latest.open).toBe(true);
  render(true);
  expect(latest.open).toBe(false);
});

it('starts folded when the plan is already finished', () => {
  render(true);
  expect(latest.open).toBe(false);
});

it('leaves the card as the user set it during the run', () => {
  render(false);
  act(() => latest.toggle());
  act(() => latest.toggle());
  render(true);
  expect(latest.open).toBe(true);
});

it('still lets the user open a folded finished plan', () => {
  render(false);
  render(true);
  act(() => latest.toggle());
  expect(latest.open).toBe(true);
});

import type { FlowComponent } from '@xyne/shared';

export const FORM_NODE_TYPES = new Set([
  'text',
  'heading',
  'button',
  'input',
  'textarea',
  'dropdown',
  'select',
  'multiselect',
  'row',
  'column',
  'card',
  'divider',
  'image',
  'link',
]);

export function countActionBarComponents(components: FlowComponent[]): number {
  const last = components[components.length - 1];
  if (last?.type === 'row') {
    return (last.children ?? []).some(child => child.type === 'button') ? 1 : 0;
  }
  let count = 0;
  while (components[components.length - 1 - count]?.type === 'button') count += 1;
  return count;
}

export const isFormScreen = (components: FlowComponent[], titled: boolean): boolean =>
  (titled || countActionBarComponents(components) > 0) &&
  components.every(component => FORM_NODE_TYPES.has(component.type));

import type { ReactElement } from 'react';
import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { CommandIcon } from './CommandIcon';

/**
 * A picked slash command, shown like T3 Code's inline context chips: no fill, the
 * command's icon and name in an accent colour. It is one atom, so a single
 * Backspace removes it, and it reads as plain "/name" in the sent text.
 */
function SlashCommandView({ node }: NodeViewProps): ReactElement {
  const name = String(node.attrs['name'] ?? '');
  const label = String(node.attrs['label'] ?? name);
  return (
    <NodeViewWrapper
      as='span'
      contentEditable={false}
      data-slash-command={name}
      title={`/${name}`}
      // Plain inline (not inline-flex) so the label sits on the same baseline as the
      // typed text; the icon is nudged onto the x-height centre with vertical-align.
      className='inline select-none whitespace-nowrap font-medium text-[oklch(0.5_0.22_264)] [[data-theme=midnight]_&]:text-[oklch(0.7_0.156_264)] [&_svg]:mr-[0.25em] [&_svg]:inline-block [&_svg]:size-[1em] [&_svg]:align-[-0.15em]'
    >
      <CommandIcon name={name} />
      {label}
    </NodeViewWrapper>
  );
}

export const SlashCommandNode = Node.create({
  name: 'slashCommand',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,

  addAttributes() {
    return {
      name: { default: '' },
      label: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-slash-command]' }];
  },

  renderHTML({ node, HTMLAttributes: attributes }) {
    return [
      'span',
      // eslint-disable-next-line @typescript-eslint/naming-convention -- DOM attribute name
      mergeAttributes(attributes, { 'data-slash-command': node.attrs['name'] as string }),
      `/${String(node.attrs['name'])}`,
    ];
  },

  renderText({ node }) {
    return `/${String(node.attrs['name'])}`;
  },

  addNodeView() {
    return ReactNodeViewRenderer(SlashCommandView);
  },
});

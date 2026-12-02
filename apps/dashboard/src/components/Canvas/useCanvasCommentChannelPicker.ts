import { createElement, Fragment, useMemo, useState, type ReactNode } from 'react';
import { ChannelVisibility } from '@xyne/shared';

import { searchChannels, useBrowsableChannels } from '../../hooks/useChannels';
import type { InputBoxProps } from '../ui/InputBox/InputBox.types';

export function useCanvasCommentChannelPicker(): Pick<
  InputBoxProps,
  'channelItems' | 'onChannelSearch'
> {
  const [query, setQuery] = useState('');
  const channels = useBrowsableChannels();
  const channelItems = useMemo(
    () =>
      searchChannels(channels, query, channels.length).map(channel => ({
        id: channel.id,
        name: channel.name,
        isPrivate: channel.visibility === ChannelVisibility.PRIVATE,
        ...(channel.description && { description: channel.description }),
      })),
    [channels, query],
  );

  return { channelItems, onChannelSearch: setQuery };
}

export function useCanvasCommentChannelNames(): ReadonlySet<string> {
  const channels = useBrowsableChannels();
  return useMemo(() => new Set(channels.map(channel => channel.name.toLowerCase())), [channels]);
}

export function renderCanvasCommentChannelReferences(
  nodes: ReactNode[],
  channelNames: ReadonlySet<string>,
): ReactNode[] {
  return nodes.map((node, index) => {
    if (typeof node !== 'string') return node;

    const parts = node.split(/((?<![\p{L}\p{N}_#/])(?:#|\u{1F512})[\p{L}\p{N}_-]+)/u);
    if (parts.length === 1) return node;

    return createElement(
      Fragment,
      { key: index },
      parts.map((part, partIndex) => {
        const name = part.replace(/^(?:#|\u{1F512})/u, '').toLowerCase();
        if (partIndex % 2 === 0 || !channelNames.has(name)) return part;

        return createElement(
          'span',
          { key: partIndex, className: 'canvas-comment-channel-reference' },
          part,
        );
      }),
    );
  });
}

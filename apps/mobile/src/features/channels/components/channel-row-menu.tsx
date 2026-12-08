import { useValue } from '@legendapp/state/react';
import { type ReactElement } from 'react';
import { useCSSVariable } from 'uniwind';

import { LayersIcon } from '@/src/features/bottom-navigation/icons';
import { StarIcon } from '@/src/features/dms/icons';
import { ContextMenu, useContextMenuState } from '@/src/ui/context-menu';
import { MENU_ICON_SIZE } from '@/src/ui/context-menu/constants';

import { useChannelActions } from '../hooks/use-channel-actions';
import { channelRow$, channelSections$ } from '../state/rows-store';
import { openSectionPicker } from '../state/section-picker-store';

const NO_SECTION_LABEL = 'None';

/**
 * What a long press on a channel offers.
 *
 * Rendered by the row, inside its `ContextMenu.Root`. `ContextMenu.Content`
 * returns null when closed, but that does not stop the hooks of whatever
 * renders it, so this gate keeps the actions, the theme colour and the row
 * reads unmounted until something is actually held: a list of rows never
 * renders for a theme change or a change in the screen's actions.
 */
export function ChannelRowMenu({ id }: { id: string }): ReactElement | null {
  const { isOpen } = useContextMenuState('ChannelRowMenu');
  if (!isOpen) return null;
  return <ChannelRowMenuContent id={id} />;
}

/**
 * Reads the row live so the label says Unstar once Star has been tapped, and
 * the section value follows a move made from the tray.
 */
function ChannelRowMenuContent({ id }: { id: string }): ReactElement {
  const { toggleStar } = useChannelActions();
  const muted = useCSSVariable('--color-spaces-text-low') as string;

  const name = useValue(() => channelRow$(id).name.get());
  const isStarred = useValue(() => channelRow$(id).isStarred.get()) === true;
  const sectionName = useValue(() => {
    const sectionId = channelRow$(id).sectionId.get();
    if (!sectionId) return null;
    return channelSections$.get().find(section => section.id === sectionId)?.name ?? null;
  });

  return (
    <ContextMenu.Content label={`#${name ?? ''}`}>
      <ContextMenu.Item
        label={isStarred ? 'Unstar' : 'Star'}
        icon={<StarIcon width={MENU_ICON_SIZE} height={MENU_ICON_SIZE} />}
        onSelect={() => toggleStar(id)}
      />
      <ContextMenu.Item
        label='Section'
        value={sectionName ?? NO_SECTION_LABEL}
        chevron
        icon={<LayersIcon width={MENU_ICON_SIZE} height={MENU_ICON_SIZE} color={muted} />}
        onSelect={() => openSectionPicker(id)}
      />
    </ContextMenu.Content>
  );
}

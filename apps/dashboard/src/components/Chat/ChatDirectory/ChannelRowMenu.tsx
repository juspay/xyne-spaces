import { useState, type ReactElement } from 'react';
import {
  CheckTickSingle,
  FolderArrowRight,
  FolderRemove,
  ThreeDotsMenuVertical,
} from '@xyne/icons';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from '../../ui/dropdown-menu';
import { AddToStreamMenuItem } from '../../Streams/components/AddToStreamMenu/AddToStreamMenu';
import { cn } from '../../../utils/classNames';
import { renderEmoji } from '../../../utils/customEmojiUtils';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { queries } from '../../../zero/queries';

type MoveToSection = (channelId: string, sectionId: string | null) => void;

interface MoveToSectionItemsProps {
  channelId: string;
  currentSectionId: string | null;
  onMoveToSection: MoveToSection;
}

/**
 * The "Move to section" choices. Reads the section list itself, and only mounts while the
 * submenu is open, so rows never depend on the list.
 */
const MoveToSectionItems = ({
  channelId,
  currentSectionId,
  onMoveToSection,
}: MoveToSectionItemsProps): ReactElement => {
  const [sections] = useCachedQuery(queries.userChannelSections({}));
  if (!sections || sections.length === 0) {
    return <DropdownMenuItem disabled>No sections yet</DropdownMenuItem>;
  }
  return (
    <>
      {sections.map(section => (
        <DropdownMenuItem
          key={section.id}
          className='gap-2'
          onClick={e => {
            e.preventDefault();
            e.stopPropagation();
            onMoveToSection(channelId, section.id);
          }}
          data-track-category='CHAT_SIDEBAR'
          data-track-name='MOVE_CHANNEL_TO_SECTION'
        >
          {section.emoji && (
            <span className='shrink-0'>{renderEmoji(section.emoji, 'size-4')}</span>
          )}
          <span className='flex-1 truncate'>{section.name}</span>
          {currentSectionId === section.id && <CheckTickSingle size={14} className='shrink-0' />}
        </DropdownMenuItem>
      ))}
    </>
  );
};

interface ChannelRowMenuProps {
  /** False until the pointer or focus reaches the row; until then a plain button stands in. */
  armed: boolean;
  onArm: () => void;
  channelId: string;
  displayName: string;
  currentSectionId: string | null;
  isStarred: boolean;
  onMoveToSection: MoveToSection;
}

/**
 * The ⋮ menu on a sidebar row. Only one can be open at a time, yet a mounted Radix dropdown
 * costs every row on every render, so the row arms it when the pointer or focus reaches the row
 * (the button only shows on row hover) and a plain button stands in until then.
 */
const ChannelRowMenu = ({
  armed,
  onArm,
  channelId,
  displayName,
  currentSectionId,
  isStarred,
  onMoveToSection,
}: ChannelRowMenuProps): ReactElement => {
  const [open, setOpen] = useState(false);

  const triggerClassName = cn(
    'items-center justify-center p-1 rounded-md hover:bg-sidebar-accent shrink-0',
    // Use display (not opacity) so the hidden trigger reserves no
    // width — otherwise it shrinks the name and truncates early.
    open ? 'flex' : 'hidden group-hover:flex',
  );
  const label = `Sidebar options for ${displayName}`;
  const icon = <ThreeDotsMenuVertical size={14} className='shrink-0' />;

  if (!armed) {
    return (
      <button
        type='button'
        className={triggerClassName}
        aria-label={label}
        data-track-category='CHAT_SIDEBAR'
        data-track-name='CHANNEL_SECTION_MENU'
        // Not reachable in practice (hovering the row arms the menu first); kept as a fallback.
        onClick={e => {
          e.preventDefault();
          e.stopPropagation();
          onArm();
          setOpen(true);
        }}
        onPointerDown={e => e.stopPropagation()}
      >
        {icon}
      </button>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type='button'
          className={triggerClassName}
          aria-label={label}
          data-track-category='CHAT_SIDEBAR'
          data-track-name='CHANNEL_SECTION_MENU'
          onClick={e => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onPointerDown={e => e.stopPropagation()}
        >
          {icon}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align='end'
        onCloseAutoFocus={e => e.preventDefault()}
        className='min-w-[180px]'
      >
        <AddToStreamMenuItem source={{ kind: 'channel', channelId }} />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className='gap-2'>
            <FolderArrowRight size={14} className='shrink-0' />
            <span className='flex-1'>Move to section</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <MoveToSectionItems
              channelId={channelId}
              currentSectionId={currentSectionId}
              onMoveToSection={onMoveToSection}
            />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {(currentSectionId || isStarred) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className='gap-2 text-destructive focus:text-destructive'
              onClick={e => {
                e.preventDefault();
                e.stopPropagation();
                onMoveToSection(channelId, null);
              }}
              data-track-category='CHAT_SIDEBAR'
              data-track-name='REMOVE_CHANNEL_FROM_SECTION'
            >
              <FolderRemove size={14} className='shrink-0' />
              <span className='flex-1'>Remove from section</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default ChannelRowMenu;

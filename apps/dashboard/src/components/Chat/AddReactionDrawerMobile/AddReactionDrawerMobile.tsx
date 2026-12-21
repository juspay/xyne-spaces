import React, { useRef, useState } from 'react';
import EmojiPicker, { EmojiStyle } from 'emoji-picker-react';
import Drawer from '../../ui/Drawer';
import { parseReactionsMd } from '@xyne/shared';
import { MobileAddReactionDrawerProps } from './types';
import { FrequentEmojiRow } from '../FrequentEmojis/FrequentEmojiRow';
import { EMOJI_PICKER_CATEGORIES } from '../../../utils/emojiPickerCategories';
import { toEmojiToken } from '../../../utils/customEmojiUtils';
import { Button } from '@/components/ui/Button';

const AddReactionDrawerMobile = ({
  messageId,
  user,
  reactionsMd,
  toggleReaction,
  customEmojis,
}: MobileAddReactionDrawerProps) => {
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const emojiPickerContainerRef = useRef<HTMLDivElement>(null);
  const reactionsData = parseReactionsMd(reactionsMd);

  // Blur search input on touch outside to dismiss mobile keyboard.
  const handleEmojiPickerTouchStart = (e: React.TouchEvent) => {
    const target = e.target as HTMLElement;
    if (!target.closest('.epr-search-container')) {
      const searchInput = emojiPickerContainerRef.current?.querySelector(
        '.epr-search-container input',
      ) as HTMLInputElement;
      if (searchInput && document.activeElement === searchInput) {
        searchInput.blur();
      }
    }
  };

  // Shared by the picker grid and the Frequently Used row. The hasReacted lookup lives in
  // `useApplyReaction`; this drawer is handed `toggleReaction` by its parent, so it keeps
  // the parent's reactions map and only adds the close behaviour.
  const applyReaction = (emojiName: string): void => {
    const hasReacted = !!user && (reactionsData[emojiName] || []).includes(user.id);

    toggleReaction({ messageId, emoji: emojiName, hasReacted });
    setEmojiPickerOpen(false);
  };

  return (
    <>
      <Button
        variant='secondary'
        size='sm'
        type='button'
        className='duration-150 inline-flex items-center justify-center rounded-full h-6 w-6'
        onClick={e => {
          e.stopPropagation();
          setEmojiPickerOpen(true);
        }}
        data-track-category='MESSAGE'
        data-track-name='OPEN_ADD_REACTION_DRAWER'
        data-track-metadata={JSON.stringify({ messageId })}
      >
        <span className='text-sm font-medium'>+</span>
      </Button>
      {/* Keeps touches inside the sheet from reaching the message row's own touch handlers (React
          bubbles portal events to the parent tree); Base UI's swipe listens inside the sheet. */}
      <span
        className='contents'
        onTouchStart={e => e.stopPropagation()}
        onTouchMove={e => e.stopPropagation()}
        onTouchEnd={e => e.stopPropagation()}
        onTouchCancel={e => e.stopPropagation()}
      >
        <Drawer
          open={emojiPickerOpen}
          onOpenChange={setEmojiPickerOpen}
          title='Add reaction'
          focusRef={emojiPickerContainerRef}
          bodyClassName='overflow-hidden'
          overlayProps={{
            'data-track-category': 'MESSAGE',
            'data-track-name': 'CLOSE_ADD_REACTION_DRAWER_BACKDROP',
          }}
        >
          {/* 75dvh in all, less the drag handle above it. */}
          <div
            ref={emojiPickerContainerRef}
            tabIndex={-1}
            className='flex h-[calc(75dvh-1.5rem)] flex-col p-2 outline-hidden'
            onTouchStart={handleEmojiPickerTouchStart}
          >
            <FrequentEmojiRow onSelect={applyReaction} messageId={messageId} />
            <EmojiPicker
              emojiStyle={EmojiStyle.NATIVE}
              style={{
                ['--epr-emoji-size' as string]: '22px',
                ['--epr-emoji-gap' as string]: '4px',
              }}
              onEmojiClick={emoji => applyReaction(toEmojiToken(emoji))}
              categories={EMOJI_PICKER_CATEGORIES}
              customEmojis={customEmojis || []}
              previewConfig={{ showPreview: true }}
              autoFocusSearch={false}
              className='w-full! min-h-0! flex-1! rounded-[inherit]! [--epr-picker-border-color:transparent]!'
            />
          </div>
        </Drawer>
      </span>
    </>
  );
};

export default AddReactionDrawerMobile;

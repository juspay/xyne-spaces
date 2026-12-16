import { memo, useCallback, useState, type ReactElement } from 'react';
import { PencilEdit } from '@xyne/icons';
import { CONVERSATION_TITLE_MAX_LENGTH } from '@xyne/shared';
import { cn } from '../../../utils/classNames';
import { useInlineEdit } from '../../../hooks/useInlineEdit';
import { useUpdateThreadTitle } from '../../../hooks/useUpdateThreadTitle';
import type { ThreadTitleInputProps, ThreadTitleProps } from './ThreadTitle.types';

function ThreadTitleInput({
  initial,
  placeholder,
  onCommit,
  onCancel,
}: ThreadTitleInputProps): ReactElement {
  const { value, setValue, inputRef, onKeyDown, onBlur } = useInlineEdit({
    initial,
    onCommit,
    onCancel,
  });

  return (
    <input
      ref={inputRef}
      value={value}
      onChange={event => setValue(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      maxLength={CONVERSATION_TITLE_MAX_LENGTH}
      placeholder={placeholder}
      aria-label='Thread title'
      data-track-category='THREAD_PANEL'
      data-track-name='RENAME_THREAD_INPUT'
      className='h-8 w-full min-w-0 flex-1 rounded-md border border-border bg-background px-1.5 text-[17px] font-semibold text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-hidden focus:ring-1 focus:ring-ring'
    />
  );
}

export const ThreadTitle = memo(function ThreadTitle({
  conversationId,
  text,
  customTitle,
  placeholder,
  multiline,
  editable,
  className,
}: ThreadTitleProps): ReactElement {
  const [isEditing, setIsEditing] = useState(false);
  const updateTitle = useUpdateThreadTitle();
  const textClassName = multiline
    ? 'line-clamp-3 wrap-break-word'
    : 'whitespace-nowrap overflow-hidden text-ellipsis';

  const handleCommit = useCallback(
    (next: string): void => {
      setIsEditing(false);
      if (next !== customTitle) {
        void updateTitle(conversationId, next);
      }
    },
    [conversationId, customTitle, updateTitle],
  );

  const handleCancel = useCallback((): void => {
    setIsEditing(false);
  }, []);

  if (editable && isEditing) {
    return (
      <ThreadTitleInput
        initial={customTitle}
        placeholder={placeholder}
        onCommit={handleCommit}
        onCancel={handleCancel}
      />
    );
  }

  if (!editable) {
    return (
      <h3 className={cn(className, textClassName)} {...(multiline && { title: text })}>
        {text}
      </h3>
    );
  }

  return (
    <h3 className={className}>
      <button
        type='button'
        onClick={() => setIsEditing(true)}
        title={multiline ? `${text}\n\nClick to rename` : 'Click to rename'}
        aria-label={`Rename thread: ${text}`}
        data-track-category='THREAD_PANEL'
        data-track-name='RENAME_THREAD'
        className='group flex max-w-full min-w-0 cursor-text items-center gap-1.5 rounded-md text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring'
      >
        <span className={cn('min-w-0', textClassName)}>{text}</span>
        <PencilEdit
          size={14}
          aria-hidden='true'
          className='shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100'
        />
      </button>
    </h3>
  );
});

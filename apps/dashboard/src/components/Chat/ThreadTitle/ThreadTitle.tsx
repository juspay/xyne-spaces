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
  className,
  onCommit,
  onCancel,
}: ThreadTitleInputProps): ReactElement {
  const { value, setValue, inputRef, onKeyDown, onBlur } = useInlineEdit({
    initial,
    onCommit,
    onCancel,
  });

  return (
    <h3 className={className}>
      <input
        ref={inputRef}
        value={value}
        onChange={event => setValue(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        maxLength={CONVERSATION_TITLE_MAX_LENGTH}
        placeholder={placeholder}
        size={Math.max(value.length, placeholder.length, 1)}
        aria-label='Thread title'
        data-track-category='THREAD_PANEL'
        data-track-name='RENAME_THREAD_INPUT'
        className='max-w-full min-w-0 border-0 bg-transparent p-0 [font:inherit] text-inherit outline-hidden [field-sizing:content] placeholder:text-muted-foreground'
      />
    </h3>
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
        {...(className && { className })}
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
        title={`${text}\n\nClick to rename`}
        aria-label={`Rename thread: ${text}`}
        data-track-category='THREAD_PANEL'
        data-track-name='RENAME_THREAD'
        className='group relative flex max-w-full min-w-0 cursor-text items-center rounded-md text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring'
      >
        <span className={cn('min-w-0', textClassName)}>{text}</span>
        <span
          aria-hidden='true'
          className='pointer-events-none absolute inset-y-0 right-0 flex items-center bg-linear-to-l from-background from-45% via-background/80 via-60% to-transparent pl-6 text-muted-foreground opacity-0 transition-opacity duration-200 ease-out group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none'
        >
          <PencilEdit size={14} />
        </span>
      </button>
    </h3>
  );
});

import type { ReactElement } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { PencilEditLine, PlusDefault } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import { FieldError, FieldLabel } from '@/components/ui/Field/Field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { useHasResourceAccess } from '@/hooks/usePermissions';
import type { RuleBookSummary } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { CALL_AUDIT_TRACK, pluralize } from './callAudit.utils';
import { LoadError } from './LoadError';

/** The value of the item that opens a new book instead of being picked. */
const NEW_BOOK = '__new__';

interface RuleBookFieldProps {
  id: string;
  ruleBooks: UseQueryResult<RuleBookSummary[]>;
  /** The picked book. Empty while none is. */
  value: string;
  onChange: (ruleBookId: string) => void;
  /** Opens a book to change it, or with null a new one. */
  onWrite: (ruleBookId: string | null) => void;
  error: string | undefined;
}

/**
 * Picks the rule book to check against, in one line: it stands beside the button that runs the audit.
 * Support admins also add and edit books from here.
 */
export const RuleBookField = ({
  id,
  ruleBooks,
  value,
  onChange,
  onWrite,
  error,
}: RuleBookFieldProps): ReactElement => {
  const canEdit = useHasResourceAccess('SUPPORT');
  const { data: books } = ruleBooks;
  const hasBooks = !!books?.length;
  // Not until the list is here: alone in it, "New rule book" would say that there are none.
  const canAdd = canEdit && !!books;

  return (
    <div className='flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 max-md:w-full md:flex-nowrap'>
      <FieldLabel htmlFor={id} className='shrink-0'>
        Rule book
      </FieldLabel>
      <Select
        value={value}
        onValueChange={picked => (picked === NEW_BOOK ? onWrite(null) : onChange(picked))}
        disabled={!hasBooks && !canAdd}
      >
        <SelectTrigger
          id={id}
          className='w-64 shrink-0 max-md:w-0 max-md:grow [&>span]:truncate'
          aria-invalid={!!error || undefined}
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Open_Rule_Books'
        >
          <SelectValue
            placeholder={ruleBooks.isPending ? 'Loading rule books...' : 'Pick a rule book'}
          />
        </SelectTrigger>
        <SelectContent
          // The same Enter would go on to the dialog of a new book, and press the first button there.
          onKeyDown={event => {
            if (event.key === 'Enter') event.preventDefault();
          }}
        >
          {books?.map(book => (
            <SelectItem key={book.id} value={book.id}>
              {`${book.name} (${pluralize(book.ruleCount, 'rule')})`}
            </SelectItem>
          ))}
          {canAdd && hasBooks && <SelectSeparator />}
          {canAdd && (
            <SelectItem
              value={NEW_BOOK}
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name='New_Rule_Book'
            >
              <span className='flex items-center gap-2'>
                <PlusDefault aria-hidden />
                New rule book
              </span>
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      {canEdit && value && (
        <Button
          type='button'
          variant='ghost'
          size='inline'
          className='h-7 shrink-0 gap-1 px-1.5 text-xs text-muted-foreground'
          aria-label='Edit rule book'
          onClick={() => onWrite(value)}
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Edit_Rule_Book'
        >
          <PencilEditLine className='size-3' aria-hidden />
          Edit
        </Button>
      )}
      {hasBooks && <FieldError error={error} className='mt-0' />}
      {ruleBooks.isLoadingError && (
        <LoadError what='rule books' onRetry={() => void ruleBooks.refetch()} />
      )}
      {books?.length === 0 && (
        <p className={cn('text-xs', error ? 'text-destructive' : 'text-muted-foreground')}>
          No rule books yet.{' '}
          {canEdit ? (
            <button
              type='button'
              onClick={() => onWrite(null)}
              className='cursor-pointer font-medium underline underline-offset-2'
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name='Add_First_Rule_Book'
            >
              Add one
            </button>
          ) : (
            'A Support admin has to add one first.'
          )}
        </p>
      )}
    </div>
  );
};

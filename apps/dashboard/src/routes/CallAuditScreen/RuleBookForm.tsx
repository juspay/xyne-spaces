import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CALL_AUDIT_LIMITS } from '@xyne/shared';
import { PlusDefault } from '@xyne/icons';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { Button } from '@/components/ui/Button';
import { Field, FieldError } from '@/components/ui/Field/Field';
import { Input } from '@/components/ui/Input';
import {
  createRuleBook,
  deleteRuleBook,
  updateRuleBook,
  type RuleBook,
} from '@/services/clients/callAuditApi';
import { getApiErrorMessage } from '@/utils/apiError';
import { CALL_AUDIT_TRACK, failedWith, pluralize } from './callAudit.utils';
import { RuleCard } from './RuleCard';
import {
  ADD_RULE_FIELD,
  BOOK_DESCRIPTION_FIELD,
  BOOK_NAME_FIELD,
  draftErrors,
  draftOf,
  isChanged,
  newRule,
  ruleFieldId,
  toInput,
  type RuleDraft,
} from './ruleBookDraft';

export interface RuleBookFormProps {
  /** The saved book, or null for a new one. */
  book: RuleBook | null;
  /** Told whether there are changes to lose. */
  onChangedChange: (changed: boolean) => void;
  onCancel: () => void;
  /** Saved under this id, or deleted (null). The form stays busy until it is done. */
  onDone: (ruleBookId: string | null) => Promise<void>;
  /** Loads the book again and starts the form over from it. */
  onReload: () => void;
}

export const RuleBookForm = ({
  book,
  onChangedChange,
  onCancel,
  onDone,
  onReload,
}: RuleBookFormProps): ReactElement => {
  const [opened] = useState(() => draftOf(book));
  const [draft, setDraft] = useState(opened);
  const [showErrors, setShowErrors] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const { rules } = draft;
  const errors = showErrors ? draftErrors(draft) : {};
  const changed = isChanged(draft, opened);
  useEffect(() => {
    onChangedChange(changed);
    return (): void => onChangedChange(false);
  }, [changed, onChangedChange]);

  // A new rule takes the focus once it is on the page.
  const addedRule = useRef<string | null>(null);
  useEffect(() => {
    if (!addedRule.current) return;
    document.getElementById(ruleFieldId(addedRule.current, 'name'))?.focus();
    addedRule.current = null;
  }, [rules]);

  const save = useMutation({
    mutationFn: () =>
      book ? updateRuleBook(book, toInput(draft)) : createRuleBook(toInput(draft)),
    onSuccess: async saved => {
      await onDone(saved.id);
      toast.success(book ? 'Rule book saved' : 'Rule book created');
    },
    onError: error => {
      if (!failedWith(error, 409)) {
        toast.error(getApiErrorMessage(error, 'Could not save the rule book'));
      }
    },
  });
  const changedByOthers = failedWith(save.error, 409);

  const remove = useMutation({
    mutationFn: deleteRuleBook,
    onSuccess: async () => {
      await onDone(null);
      toast.success('Rule book deleted');
    },
    onError: error => {
      setConfirmingDelete(false);
      toast.error(getApiErrorMessage(error, 'Could not delete the rule book'));
    },
  });

  const handleSave = (): void => {
    const [firstError] = Object.keys(draftErrors(draft));
    setShowErrors(firstError !== undefined);
    if (firstError === undefined) save.mutate();
    else document.getElementById(firstError)?.focus();
  };

  const setRules = (change: (current: RuleDraft[]) => RuleDraft[]): void =>
    setDraft(current => ({ ...current, rules: change(current.rules) }));

  const handleAddRule = (): void => {
    const rule = newRule();
    addedRule.current = rule.key;
    setRules(current => [...current, rule]);
  };

  const handleDeleteRule = (rule: RuleDraft, index: number): void => {
    setRules(current => current.filter(({ key }) => key !== rule.key));
    if (!rule.name.trim() && !rule.content.trim()) return;
    toast(`Rule ${index + 1} deleted`, {
      action: {
        label: 'Undo',
        onClick: () =>
          setRules(current => [...current.slice(0, index), rule, ...current.slice(index)]),
      },
    });
  };

  return (
    <>
      <div className='min-h-0 flex-1 overflow-y-auto px-6 py-5'>
        <fieldset disabled={save.isPending} className='flex min-w-0 flex-col gap-6'>
          <div className='flex flex-col gap-4'>
            <Field
              label='Name'
              required
              htmlFor={BOOK_NAME_FIELD}
              error={errors[BOOK_NAME_FIELD]}
              className='gap-1.5'
            >
              <Input
                id={BOOK_NAME_FIELD}
                value={draft.name}
                onChange={event => setDraft(current => ({ ...current, name: event.target.value }))}
                placeholder='Support call quality'
                aria-invalid={BOOK_NAME_FIELD in errors}
              />
            </Field>
            <Field
              label='Description'
              optional
              htmlFor={BOOK_DESCRIPTION_FIELD}
              error={errors[BOOK_DESCRIPTION_FIELD]}
              className='gap-1.5'
            >
              <Input
                id={BOOK_DESCRIPTION_FIELD}
                value={draft.description}
                onChange={event =>
                  setDraft(current => ({ ...current, description: event.target.value }))
                }
                placeholder='Which calls this rule book is for'
                aria-invalid={BOOK_DESCRIPTION_FIELD in errors}
              />
            </Field>
          </div>

          <section className='flex flex-col gap-3' aria-labelledby='rule-book-rules'>
            <h3 id='rule-book-rules' className='text-sm font-semibold text-foreground'>
              Rules
              <span className='ml-2 font-normal text-muted-foreground'>
                {rules.length} of {CALL_AUDIT_LIMITS.rules}
              </span>
            </h3>
            <ol className='flex flex-col gap-3'>
              {rules.map((rule, index) => (
                <RuleCard
                  key={rule.key}
                  rule={rule}
                  number={index + 1}
                  errors={errors}
                  onChange={change =>
                    setRules(current =>
                      current.map(item => (item.key === rule.key ? { ...item, ...change } : item)),
                    )
                  }
                  onDelete={() => handleDeleteRule(rule, index)}
                />
              ))}
            </ol>
            <div>
              <Button
                id={ADD_RULE_FIELD}
                type='button'
                variant='outline'
                size='sm'
                disabled={rules.length >= CALL_AUDIT_LIMITS.rules}
                onClick={handleAddRule}
                data-track-category={CALL_AUDIT_TRACK}
                data-track-name='Add_Rule'
              >
                <PlusDefault aria-hidden />
                Add rule
              </Button>
              <FieldError error={errors[ADD_RULE_FIELD]} />
            </div>
          </section>
        </fieldset>
      </div>

      <div className='flex flex-col gap-3 border-t border-border px-6 py-4'>
        {changedByOthers && (
          <div role='alert' className='flex flex-wrap items-center gap-3'>
            <p className='min-w-0 flex-1 basis-80 text-sm text-destructive'>
              Not saved: someone else changed this rule book after you opened it. Copy what you want
              to keep, then load their version.
            </p>
            <Button
              type='button'
              variant='outline'
              size='sm'
              onClick={onReload}
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name='Load_Latest_Rule_Book'
            >
              Load their version
            </Button>
          </div>
        )}
        <div className='flex items-center justify-end gap-2'>
          {book && (
            <Button
              type='button'
              variant='ghost'
              className='mr-auto text-destructive hover:text-destructive'
              disabled={save.isPending}
              onClick={() => setConfirmingDelete(true)}
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name='Delete_Rule_Book'
            >
              Delete
            </Button>
          )}
          <Button
            type='button'
            variant='outline'
            onClick={onCancel}
            data-track-category={CALL_AUDIT_TRACK}
            data-track-name='Cancel_Rule_Book'
          >
            Cancel
          </Button>
          <Button
            type='button'
            loading={save.isPending}
            onClick={handleSave}
            data-track-category={CALL_AUDIT_TRACK}
            data-track-name='Save_Rule_Book'
          >
            Save
          </Button>
        </div>
      </div>

      {book && (
        <ConfirmDialog
          open={confirmingDelete}
          onOpenChange={setConfirmingDelete}
          title={`Delete "${book.name}"?`}
          description={`This removes the rule book and its ${pluralize(book.rules.length, 'rule')} for everyone in the workspace. You cannot get it back.`}
          confirmLabel='Delete rule book'
          danger
          loading={remove.isPending}
          onConfirm={() => remove.mutate(book.id)}
          trackCategory={CALL_AUDIT_TRACK}
        />
      )}
    </>
  );
};

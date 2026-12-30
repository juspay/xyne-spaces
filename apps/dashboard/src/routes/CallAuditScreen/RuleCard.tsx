import type { ReactElement } from 'react';
import { DeleteDustbin01 } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field/Field';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import { ruleFieldId, type RuleDraft } from './ruleBookDraft';

interface RuleCardProps {
  rule: RuleDraft;
  /** Its place in the book, from 1. */
  number: number;
  /** By field id. */
  errors: Record<string, string>;
  onChange: (change: Partial<Pick<RuleDraft, 'name' | 'content'>>) => void;
  onDelete: () => void;
}

export const RuleCard = ({
  rule,
  number,
  errors,
  onChange,
  onDelete,
}: RuleCardProps): ReactElement => {
  const nameId = ruleFieldId(rule.key, 'name');
  const contentId = ruleFieldId(rule.key, 'content');

  return (
    <li className='flex flex-col gap-3 rounded-lg border border-border p-4'>
      <div className='flex items-center justify-between'>
        <h4 className='text-sm font-medium text-foreground'>Rule {number}</h4>
        <Button
          type='button'
          variant='ghost'
          size='iconSm'
          aria-label={`Delete rule ${number}`}
          title={`Delete rule ${number}`}
          onClick={onDelete}
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Delete_Rule'
        >
          <DeleteDustbin01 aria-hidden />
        </Button>
      </div>
      <Field label='Name' required htmlFor={nameId} error={errors[nameId]} className='gap-1.5'>
        <Input
          id={nameId}
          value={rule.name}
          onChange={event => onChange({ name: event.target.value })}
          placeholder='Did not greet the caller'
          aria-invalid={nameId in errors}
        />
      </Field>
      <Field
        label='What the agent must or must not do'
        required
        htmlFor={contentId}
        error={errors[contentId]}
        className='gap-1.5'
      >
        <Textarea
          id={contentId}
          value={rule.content}
          onChange={event => onChange({ content: event.target.value })}
          placeholder='The agent must open the call with a greeting and their name. Allowed: a greeting in another language.'
          aria-invalid={contentId in errors}
          className='field-sizing-content resize-y'
        />
      </Field>
    </li>
  );
};

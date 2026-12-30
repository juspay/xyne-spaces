import { useMemo, type ReactElement } from 'react';
import { UserType, type User } from '@xyne/shared';
import type { AssigneePickerProps } from '@xyne/workflow-ui';
import { X } from 'lucide-react';
import { SearchUser } from '../../components/ui/SearchUser/SearchUser';
import { useActiveUsers } from '../../hooks/useUsers';

// The `assigneePicker` slot of @xyne/workflow-ui: who may approve a "Wait for human" step. The
// step stores emails (its `assignee` field); on save the backend turns them into approver rows
// (workflowsV2/stepAssignees.ts), so a named person can answer the step without a role on the
// workflow. People only: app and agent bots cannot approve.

/** One email or a list of them, as the step stores it; anything else names no one. */
const emailsOf = (value: unknown): string[] => {
  const raw =
    typeof value === 'string'
      ? [value]
      : Array.isArray(value)
        ? value.filter((item): item is string => typeof item === 'string')
        : [];
  return [...new Set(raw.map(email => email.trim().toLowerCase()).filter(Boolean))];
};

const WorkflowAssigneePicker = ({
  value,
  onChange,
  readOnly,
}: AssigneePickerProps): ReactElement => {
  const users = useActiveUsers();
  const emails = useMemo(() => emailsOf(value), [value]);

  const people = useMemo(
    () => users.filter(user => user.userType === UserType.USER && !!user.email),
    [users],
  );
  const peopleIds = useMemo(() => new Set(people.map(user => user.id)), [people]);
  const byEmail = useMemo(
    () => new Map(people.map(user => [(user.email ?? '').toLowerCase(), user])),
    [people],
  );

  const selected = emails.flatMap(email => {
    const user = byEmail.get(email);
    return user ? [user] : [];
  });
  // Emails that name no one here (typed by hand, or the person left): kept until removed, so
  // opening a step never silently drops what its author wrote.
  const unknown = emails.filter(email => !byEmail.has(email));

  const emit = (next: string[]): void => onChange(next.length > 0 ? next : undefined);

  return (
    <div className='flex flex-col gap-1.5'>
      <div className='text-sm font-medium text-foreground'>Approvers</div>
      <SearchUser
        selectedUsers={selected}
        onUsersChange={(next: User[]) =>
          emit([...next.map(user => (user.email ?? '').toLowerCase()).filter(Boolean), ...unknown])
        }
        allowedUserIds={peopleIds}
        placeholder='Add approvers by name or email'
        label=''
        hintText=''
        disabled={{ value: !!readOnly }}
      />
      <p className='text-xs text-muted-foreground'>
        Can approve this step even without access to the workflow. Owners and editors can always
        approve.
      </p>
      {unknown.length > 0 ? (
        <div className='flex flex-wrap gap-1.5'>
          {unknown.map(email => (
            <span
              key={email}
              className='inline-flex items-center gap-1 rounded-md border border-dashed border-border px-2 py-0.5 text-xs text-muted-foreground'
              title='Not a person in this workspace: they cannot approve'
            >
              {email}
              {readOnly ? null : (
                <button
                  type='button'
                  aria-label={`Remove ${email}`}
                  onClick={() => emit(emails.filter(other => other !== email))}
                  className='opacity-70 hover:opacity-100'
                  data-track-category='Workflows'
                  data-track-name='WORKFLOW_ASSIGNEE_REMOVE_UNKNOWN'
                >
                  <X className='size-3' />
                </button>
              )}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
};

export default WorkflowAssigneePicker;

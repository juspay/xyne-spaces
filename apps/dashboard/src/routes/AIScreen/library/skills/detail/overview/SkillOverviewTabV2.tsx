import { useState, type ReactElement } from 'react';
import { PencilEditLine, Share01 } from '@xyne/icons';
import { ClawSealedText } from '@/components/ClawDeviceApproval/ClawDeviceApproval';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import type { Skill } from '@/services/claw/clawSkillsTypes';
import { Pill } from '../../../shared/primitives/Pill';
import {
  DetailCard,
  DetailEmpty,
  DetailLockedNote,
  DetailProse,
  DetailSection,
  ReadOnlyBadge,
} from '../../../shared/primitives/DetailPrimitives';
import type { SkillDetailActions } from '../useSkillDetailActions';

const FIELD =
  'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm leading-5 text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-ring';
const LOCK_NOTE =
  'Only an admin can change a skill the whole org uses. A personal skill is changed by its owner.';

export function SkillOverviewTabV2({
  skill,
  actions,
}: {
  skill: Skill;
  actions: SkillDetailActions;
}): ReactElement {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const { canEdit } = actions;
  const saving = actions.busy.uploading;

  const startEdit = (): void => {
    setName(skill.name);
    setDescription(skill.description);
    setEditing(true);
  };
  const save = async (): Promise<void> => {
    if (await actions.saveDetails({ name: name.trim(), description: description.trim() })) {
      setEditing(false);
    }
  };

  return (
    <div className='flex w-full flex-col gap-8'>
      <DetailSection
        label='Description'
        info='What this skill is for, shown wherever it can be attached'
        {...(canEdit ? {} : { trailing: <ReadOnlyBadge />, trailingAlign: 'end' as const })}
      >
        <DetailCard>
          {!canEdit && <DetailLockedNote>{LOCK_NOTE}</DetailLockedNote>}
          {editing ? (
            <div className='flex w-full flex-col gap-3 p-4'>
              <input
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder='Skill name'
                aria-label='Skill name'
                data-track-category='Claw Agents'
                data-track-name='Skill detail v2: name'
                className={FIELD}
              />
              <textarea
                value={description}
                onChange={e => setDescription(e.target.value)}
                placeholder='What this skill is for'
                aria-label='Skill description'
                data-track-category='Claw Agents'
                data-track-name='Skill detail v2: description'
                className={`${FIELD} h-24 resize-y`}
              />
              <div className='flex justify-end gap-2'>
                <button
                  type='button'
                  onClick={() => setEditing(false)}
                  disabled={saving}
                  data-track-category='Claw Agents'
                  data-track-name='Skill detail v2: cancel edit'
                  className='flex h-7 items-center rounded-md px-2 text-sm leading-5 text-muted-foreground hover:bg-muted disabled:pointer-events-none disabled:opacity-50'
                >
                  Cancel
                </button>
                <button
                  type='button'
                  onClick={() => void save()}
                  disabled={saving || !name.trim()}
                  data-track-category='Claw Agents'
                  data-track-name='Skill detail v2: save edit'
                  className='flex h-7 items-center rounded-md bg-foreground px-2 text-sm leading-5 text-background hover:bg-foreground/90 disabled:pointer-events-none disabled:opacity-50'
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          ) : (
            <div className='flex w-full items-start gap-3'>
              <div className='min-w-0 flex-1'>
                {skill.description ? (
                  <DetailProse>{skill.description}</DetailProse>
                ) : (
                  <DetailEmpty>No description added</DetailEmpty>
                )}
              </div>
              {canEdit && (
                <button
                  type='button'
                  onClick={startEdit}
                  aria-label='Edit name and description'
                  data-track-category='Claw Agents'
                  data-track-name='Skill detail v2: edit details'
                  className='m-3 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted'
                >
                  <PencilEditLine className='size-4' aria-hidden />
                </button>
              )}
            </div>
          )}
        </DetailCard>
      </DetailSection>

      {actions.canRequestGlobal && (
        <DetailSection label='Sharing' info='Ask an admin to make this skill available to everyone'>
          <DetailCard>
            <div className='flex w-full items-center gap-3 p-4'>
              <div className='min-w-0 flex-1 text-sm leading-5 text-foreground/60'>
                {actions.declined ? (
                  <>
                    Not approved
                    {actions.declined.note ? (
                      <>
                        :{' '}
                        <ClawSealedText value={actions.declined.note}>
                          {actions.declined.note}
                        </ClawSealedText>
                      </>
                    ) : null}
                  </>
                ) : (
                  'This skill is personal. An admin can share it with the whole org.'
                )}
              </div>
              {actions.requested ? (
                <Pill tone='warning' size='md'>
                  Requested
                </Pill>
              ) : (
                <button
                  type='button'
                  onClick={() => void actions.requestGlobal()}
                  disabled={actions.busy.requesting}
                  data-track-category='Claw Agents'
                  data-track-name='Skill detail v2: request global'
                  className='flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-muted px-2 text-sm leading-5 text-foreground hover:bg-muted/70 disabled:pointer-events-none disabled:opacity-50'
                >
                  <Share01 className='size-3.5' aria-hidden />
                  {actions.declined ? 'Request again' : 'Request to share with org'}
                </button>
              )}
            </div>
          </DetailCard>
        </DetailSection>
      )}

      {canEdit && (
        <DetailSection label='Danger Zone' info='Irreversible actions on this skill'>
          <DetailCard>
            <div className='flex w-full items-center gap-3 p-4'>
              <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
                <span className='flex min-w-0 items-center gap-1.5'>
                  <span className='truncate text-sm font-medium leading-[22px] text-foreground'>
                    Delete this skill
                  </span>
                  <Pill tone='neutral'>{skill.scope === 'global' ? 'Global' : 'Personal'}</Pill>
                </span>
                <span className='truncate text-sm leading-5 text-foreground/60'>
                  Once you delete a skill, there is no going back. Please be certain.
                </span>
              </div>
              <button
                type='button'
                onClick={() => setDeleteOpen(true)}
                disabled={actions.busy.deleting}
                data-track-category='Claw Agents'
                data-track-name='Skill detail v2: delete skill'
                className='flex h-7 shrink-0 items-center rounded-md bg-destructive/15 px-2 text-sm leading-5 text-destructive transition-colors hover:bg-destructive/25 disabled:pointer-events-none disabled:opacity-50'
              >
                Delete this skill
              </button>
            </div>
          </DetailCard>
        </DetailSection>
      )}

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title='Delete this skill?'
        description={`${skill.label || skill.name} will be removed from every agent and subagent using it. This can't be undone.`}
        confirmLabel='Delete'
        danger
        loading={actions.busy.deleting}
        onConfirm={() => void actions.remove()}
      />
    </div>
  );
}

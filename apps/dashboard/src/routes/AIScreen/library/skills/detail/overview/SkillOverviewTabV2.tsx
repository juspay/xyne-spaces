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
import { Button } from '@/components/ui/Button';

const FIELD =
  'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm leading-5 text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:ring-1 focus:ring-ring';
const LOCK_NOTE = 'Only the person who created this skill, or an admin, can change it.';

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
                <Button
                  variant='ghost'
                  size='sm'
                  type='button'
                  onClick={() => setEditing(false)}
                  disabled={saving}
                  data-track-category='Claw Agents'
                  data-track-name='Skill detail v2: cancel edit'
                  className='flex items-center'
                >
                  Cancel
                </Button>
                <Button
                  variant='secondary'
                  size='sm'
                  type='button'
                  onClick={() => void save()}
                  disabled={saving || !name.trim()}
                  data-track-category='Claw Agents'
                  data-track-name='Skill detail v2: save edit'
                  className='flex items-center bg-foreground text-sm text-background hover:bg-foreground/90'
                >
                  {saving ? 'Saving…' : 'Save'}
                </Button>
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
                <Button
                  variant='ghost'
                  size='icon-sm'
                  type='button'
                  onClick={startEdit}
                  aria-label='Edit name and description'
                  data-track-category='Claw Agents'
                  data-track-name='Skill detail v2: edit details'
                  className='m-3 flex shrink-0 items-center justify-center'
                >
                  <PencilEditLine className='size-4' aria-hidden />
                </Button>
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
                <Button
                  variant='secondary'
                  size='sm'
                  type='button'
                  onClick={() => void actions.requestGlobal()}
                  disabled={actions.busy.requesting}
                  data-track-category='Claw Agents'
                  data-track-name='Skill detail v2: request global'
                  className='flex shrink-0 items-center gap-1.5'
                >
                  <Share01 className='size-3.5' aria-hidden />
                  {actions.declined ? 'Request again' : 'Request to share with org'}
                </Button>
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
              <Button
                variant='destructive'
                size='sm'
                type='button'
                onClick={() => setDeleteOpen(true)}
                disabled={actions.busy.deleting}
                data-track-category='Claw Agents'
                data-track-name='Skill detail v2: delete skill'
                className='flex shrink-0 items-center'
              >
                Delete this skill
              </Button>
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

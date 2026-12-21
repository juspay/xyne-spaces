import type { ReactElement } from 'react';
import { PencilEditLine } from '@xyne/icons';
import type { DraftAgentEditor } from '../useDraftAgentEditor';
import { Button } from '@/components/ui/Button';

/**
 * Edit ⇄ Save/Cancel for the draft's identity. Nothing is persisted here — the
 * saved values ride in `agent-edits` and are applied when the draft is approved,
 * the same round-trip the tool and model edits already use.
 */
export function IdentityEditControls({ editor }: { editor: DraftAgentEditor }): ReactElement {
  if (!editor.editingIdentity) {
    return (
      <Button
        type='button'
        variant='outline'
        size='sm'
        onClick={(): void => editor.startIdentityEdit('name')}
        className='h-7 shrink-0'
        data-track-category='AGENT_ARTIFACT'
        data-track-name='EDIT_DRAFT_IDENTITY'
      >
        <PencilEditLine size={14} className='shrink-0 size-3.5' />
        Edit
      </Button>
    );
  }

  return (
    <div className='flex shrink-0 items-center gap-2'>
      <Button
        type='button'
        variant='outline'
        size='sm'
        onClick={editor.cancelIdentityEdit}
        className='h-7 shrink-0'
        data-track-category='AGENT_ARTIFACT'
        data-track-name='CANCEL_DRAFT_IDENTITY'
      >
        Cancel
      </Button>
      <Button
        type='button'
        size='sm'
        onClick={editor.saveIdentity}
        className='h-7 shrink-0'
        data-track-category='AGENT_ARTIFACT'
        data-track-name='SAVE_DRAFT_IDENTITY'
      >
        Save
      </Button>
    </div>
  );
}

import { useCallback, useState, type ReactElement } from 'react';
import { View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { useAuth } from '@/src/contexts/AuthContext';
import { useWorkspaces } from '@/src/hooks/useWorkspaces';
import { Dialog } from '@/src/ui/dialog';
import { OfficeGlyph } from '@/src/ui/icons';

const MAX_NAME_LENGTH = 50;
const ICON_TILE_SIZE = 44;
const ICON_SIZE = 22;

type CreateWorkspaceDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** Names and creates a workspace in the current organisation. */
export function CreateWorkspaceDialog({
  open,
  onOpenChange,
}: CreateWorkspaceDialogProps): ReactElement {
  const [isCreating, setIsCreating] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      // A tap on the dim mustn't drop a workspace half made.
      dismissible={!isCreating}
      accessibilityLabel='New workspace'
    >
      <NewWorkspaceForm isCreating={isCreating} onCreatingChange={setIsCreating} />
    </Dialog>
  );
}

/** Inside the dialog, so its name starts empty each time the dialog opens. */
function NewWorkspaceForm({
  isCreating,
  onCreatingChange,
}: {
  isCreating: boolean;
  onCreatingChange: (isCreating: boolean) => void;
}): ReactElement {
  const { user, createWorkspace } = useAuth();
  const { workspaces } = useWorkspaces();
  const orgName = workspaces.find(workspace => workspace.id === user?.workspaceId)?.orgName;

  const [name, setName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);

  const trimmedName = name.trim();
  const canSubmit = trimmedName.length > 0 && !isCreating;

  const handleCreate = useCallback(async (): Promise<void> => {
    if (!canSubmit) {
      return;
    }

    onCreatingChange(true);
    setCreateError(null);
    try {
      // Deliberately nothing after this on success. Applying the new session
      // bumps `workspaceSessionKey`, which remounts the shell — that tears this
      // dialog down with it, so any continuation here would be running against
      // an unmounted tree. Refetching the workspace list would be wasted too:
      // the query is keyed by the old workspace id, and the remounted shell
      // fetches under the new one.
      await createWorkspace(trimmedName);
    } catch (caught: unknown) {
      setCreateError(caught instanceof Error ? caught.message : 'Failed to create workspace.');
      onCreatingChange(false);
    }
  }, [canSubmit, createWorkspace, onCreatingChange, trimmedName]);

  return (
    <>
      <Dialog.Title>New workspace</Dialog.Title>
      {orgName ? <Dialog.Description>In {orgName}</Dialog.Description> : null}

      <Dialog.Field
        focusOnOpen
        leading={<OfficeTile />}
        value={name}
        onChangeText={value => {
          setName(value);
          if (createError) setCreateError(null);
        }}
        error={createError}
        placeholder='Workspace name'
        maxLength={MAX_NAME_LENGTH}
        autoCapitalize='words'
        autoCorrect={false}
        editable={!isCreating}
        returnKeyType='done'
        onSubmitEditing={() => void handleCreate()}
        accessibilityLabel='Workspace name'
      />

      <Dialog.Actions>
        <Dialog.Close disabled={isCreating}>Cancel</Dialog.Close>
        <Dialog.Action onPress={() => void handleCreate()} disabled={!canSubmit} busy={isCreating}>
          Create
        </Dialog.Action>
      </Dialog.Actions>
    </>
  );
}

/** The field's mark: an office, the same whatever the name, in a quiet tile. */
function OfficeTile(): ReactElement {
  const fill = useCSSVariable('--color-spaces-fill') as string;
  const muted = useCSSVariable('--color-spaces-muted') as string;

  return (
    <View
      className='items-center justify-center'
      style={{
        width: ICON_TILE_SIZE,
        height: ICON_TILE_SIZE,
        borderRadius: Math.round(ICON_TILE_SIZE * 0.24),
        backgroundColor: fill,
      }}
    >
      <OfficeGlyph size={ICON_SIZE} color={muted} />
    </View>
  );
}

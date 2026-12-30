import { useCallback, type ReactElement } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '../ui/Button/index';
import {
  publishArtifactApp,
  unpublishArtifactApp,
  type ArtifactAppDetail,
} from '../../services/claw/artifactAppsService';
import { clawErrorText } from '../../services/claw/clawRequest';

export interface ArtifactAppPublishButtonProps {
  app: Pick<ArtifactAppDetail, 'id' | 'isOwner' | 'visibility' | 'publishedVersionId'>;
  versionId: string;
  compact?: boolean;
  onError: (message: string | null) => void;
}

export function ArtifactAppPublishButton({
  app,
  versionId,
  compact = false,
  onError,
}: ArtifactAppPublishButtonProps): ReactElement | null {
  const queryClient = useQueryClient();
  const invalidate = useCallback((): void => {
    void queryClient.invalidateQueries({ queryKey: ['artifact-app', app.id] });
    void queryClient.invalidateQueries({ queryKey: ['artifact-apps'] });
  }, [queryClient, app.id]);

  const publish = useMutation({
    mutationFn: () => publishArtifactApp(app.id, versionId),
    onSuccess: invalidate,
    onError: (e: unknown) => onError(clawErrorText(e, 'Could not publish this app.')),
  });
  const unpublish = useMutation({
    mutationFn: () => unpublishArtifactApp(app.id),
    onSuccess: invalidate,
    onError: (e: unknown) => onError(clawErrorText(e, 'Could not unpublish this app.')),
  });

  if (!app.isOwner) return null;

  const isPublished = app.visibility === 'WORKSPACE';
  const pinnedHere = app.publishedVersionId === versionId;
  const busy = publish.isPending || unpublish.isPending;
  const size = compact ? 'sm' : 'default';
  const className = compact ? 'h-7 px-2.5 text-xs' : undefined;
  const publishLabel = isPublished
    ? 'Publish this version'
    : compact
      ? 'Publish'
      : 'Publish to workspace';
  const run = (action: typeof publish | typeof unpublish): void => {
    onError(null);
    action.mutate();
  };

  return (
    <>
      {isPublished && (
        <Button
          variant='secondary'
          size={size}
          className={className}
          disabled={busy}
          onClick={() => run(unpublish)}
          data-track-category='AskAI'
          data-track-name='ArtifactAppUnpublish'
        >
          Unpublish
        </Button>
      )}
      {!(isPublished && pinnedHere) && (
        <Button
          size={size}
          className={className}
          disabled={busy}
          onClick={() => run(publish)}
          data-track-category='AskAI'
          data-track-name='ArtifactAppPublish'
        >
          {publishLabel}
        </Button>
      )}
    </>
  );
}

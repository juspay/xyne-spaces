import type { ReactElement } from 'react';
import { PanelRightOpen } from 'lucide-react';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import { cn } from '../../utils/classNames';
import { useArtifactPanelHostAvailable } from '../../utils/artifactOpenMode';
import {
  selectArtifactPanelCollapsedWithTabs,
  setArtifactPanelCollapsed,
  useArtifactPanelSelector,
} from './artifactPanelStore';

export const ArtifactPanelToggle = ({ className }: { className?: string }): ReactElement | null => {
  const canShowPanel = useArtifactPanelHostAvailable();
  const isCollapsedWithTabs = useArtifactPanelSelector(selectArtifactPanelCollapsedWithTabs);
  if (!canShowPanel || !isCollapsedWithTabs) return null;

  return (
    <Tooltip content='Show side panel' side='bottom'>
      <Button
        variant='ghost'
        size='sm'
        aria-label='Show side panel'
        onClick={() => setArtifactPanelCollapsed(false)}
        className={cn('h-7 w-7 rounded-lg', className)}
        data-track-category='CHANNELS'
        data-track-name='SHOW_ARTIFACT_PANEL'
      >
        <PanelRightOpen size={16} />
      </Button>
    </Tooltip>
  );
};

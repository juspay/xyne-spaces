import type { ReactElement } from 'react';
import {
  Activity,
  Bug,
  BulbDefault,
  ClipboardText,
  ClockDefault,
  ColorPalette,
  EraserDefault,
  Film,
  FocusTarget,
  GitPullRequest,
  GraduationHat,
  GridDashboard01,
  LightningThunderElectricOn,
  ListCheck,
  ListPlus,
  MinimizeTwoArrow,
  PluginAddonPuzzle,
  PointerCursorClick,
  QuestionMarkCircle,
  ShieldBug,
  SparkleAi02,
  SquareSlash,
  StopSquare,
  VideoRecording,
} from '@xyne/icons';

const CLASS = 'size-[18px] shrink-0';
const STROKE = 1.75;

/** The icon for a slash command, by its registry name (packages/shared/src/commands.ts). */
export function CommandIcon({ name }: { name: string }): ReactElement {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- DOM attribute name
  const props = { className: CLASS, strokeWidth: STROKE, 'aria-hidden': true } as const;
  switch (name) {
    case 'goal':
      return <FocusTarget {...props} />;
    case 'experiment':
      return <SparkleAi02 {...props} />;
    case 'understanding':
      return <BulbDefault {...props} />;
    case 'framework':
      return <PluginAddonPuzzle {...props} />;
    case 'security-scan':
      return <ShieldBug {...props} />;
    case 'repo-history':
      return <ClockDefault {...props} />;
    case 'ui-test':
      return <PointerCursorClick {...props} />;
    case 'design':
      return <ColorPalette {...props} />;
    case 'dashboard':
      return <GridDashboard01 {...props} />;
    case 'explainer':
      return <Film {...props} />;
    case 'learn':
      return <GraduationHat {...props} />;
    case 'review':
      return <GitPullRequest {...props} />;
    case 'spec':
      return <ClipboardText {...props} />;
    case 'record-skill':
      return <VideoRecording {...props} />;
    case 'stop':
      return <StopSquare {...props} />;
    case 'clear':
      return <EraserDefault {...props} />;
    case 'compact':
      return <MinimizeTwoArrow {...props} />;
    case 'queue':
      return <ListPlus {...props} />;
    case 'fast':
      return <LightningThunderElectricOn {...props} />;
    case 'status':
      return <Activity {...props} />;
    case 'debug':
      return <Bug {...props} />;
    case 'eval':
      return <ListCheck {...props} />;
    case 'help':
      return <QuestionMarkCircle {...props} />;
    default:
      return <SquareSlash {...props} />;
  }
}

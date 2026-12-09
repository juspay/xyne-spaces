import type { DesktopHandoffPhase } from '@/hooks/useDesktopHandoff';

export type HandoffCopyByPhase = Record<
  DesktopHandoffPhase,
  { title: string; description: string }
>;

export interface HandoffStatusIconProps {
  phase: DesktopHandoffPhase;
}

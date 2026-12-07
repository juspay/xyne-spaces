import type { ComponentType, ReactElement } from 'react';
import * as Icons from '@xyne/icons';
import { DiamondComponent, ICON_META, type PikaIconProps } from '@xyne/icons';
import type { AppIconProps } from './AppIcon';

type IconComponent = ComponentType<PikaIconProps>;

const COMPONENT_BY_NAME: ReadonlyMap<string, string> = new Map(
  ICON_META.map(m => [m.name, m.component]),
);

/** The component for a name, or null when the set has no such icon. */
function resolveAppIcon(name: string | null | undefined): IconComponent | null {
  if (!name) return null;
  const component = COMPONENT_BY_NAME.get(name);
  if (!component) return null;
  return (Icons as unknown as Record<string, IconComponent | undefined>)[component] ?? null;
}

const APP_ICON_FALLBACK: IconComponent = DiamondComponent;

export default function AppIconGlyph({ name, ...props }: AppIconProps): ReactElement {
  const Icon = resolveAppIcon(name) ?? APP_ICON_FALLBACK;
  return <Icon {...props} />;
}

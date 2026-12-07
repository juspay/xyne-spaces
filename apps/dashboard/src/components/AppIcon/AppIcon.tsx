import { DiamondComponent, type PikaIconProps } from '@xyne/icons';
import { lazyComponent } from '../../utils/lazyComponent';

// `PikaIconProps` carries its own optional `name` (the icon's baked-in id);
// ours is the LOOKUP key and may be null, so it has to replace, not intersect.
export type AppIconProps = { name: string | null | undefined } & Omit<PikaIconProps, 'name'>;

// Icons are looked up by a name stored at runtime, so the glyph chunk holds the whole icon set.
export const AppIcon = lazyComponent<AppIconProps>(
  async () => ({ default: (await import('./AppIconGlyph')).default }),
  ({ size = 24, className, style }) => (
    <svg width={size} height={size} className={className} style={style} aria-hidden='true' />
  ),
  ({ name: _name, ...props }) => <DiamondComponent {...props} />,
);

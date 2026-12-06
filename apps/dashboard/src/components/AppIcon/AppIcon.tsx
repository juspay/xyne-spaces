import { Suspense, lazy, type ReactElement } from 'react';
import type { PikaIconProps } from '@xyne/icons';

// `PikaIconProps` carries its own optional `name` (the icon's baked-in id);
// ours is the LOOKUP key and may be null, so it has to replace, not intersect.
export type AppIconProps = { name: string | null | undefined } & Omit<PikaIconProps, 'name'>;

const AppIconGlyph = lazy(() => import('./AppIconGlyph'));

export const AppIcon = (props: AppIconProps): ReactElement => {
  const size = props.size ?? 24;
  return (
    <Suspense
      fallback={
        <svg
          width={size}
          height={size}
          className={props.className}
          style={props.style}
          aria-hidden='true'
        />
      }
    >
      <AppIconGlyph {...props} />
    </Suspense>
  );
};

import type { ReactElement, ReactNode } from 'react';

/**
 * The shared Dialog hides its title and has no padding, so every dependency dialog draws its own
 * heading and spacing here.
 */
export const DependencyDialogFrame = ({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}): ReactElement => (
  <div className='flex flex-col gap-4 p-5'>
    <div className='flex flex-col gap-1'>
      <h2 className='text-base font-semibold text-foreground'>{title}</h2>
      {description && <p className='text-sm text-muted-foreground'>{description}</p>}
    </div>
    {children}
  </div>
);

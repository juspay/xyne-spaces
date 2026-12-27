import type { ReactElement } from 'react';
import { Button } from '@/components/ui/Button';

export interface SidebarNavItemProps {
  icon: ReactElement;
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  trackName?: string;
}

export const SidebarNavItem = ({
  icon,
  label,
  onClick,
  disabled,
  trackName,
}: SidebarNavItemProps): ReactElement => (
  <Button
    size='lg'
    variant='ghost'
    type='button'
    onClick={onClick}
    disabled={disabled}
    title={disabled ? 'Coming soon' : undefined}
    className={`justify-start gap-2.5 px-2.5 text-sm disabled:pointer-events-auto disabled:cursor-default disabled:opacity-100 ${
      disabled
        ? 'text-xyne-gray-400'
        : 'text-xyne-gray-600 hover:bg-xyne-gray-100 hover:text-xyne-gray-600'
    }`}
    data-track-category='DYNAMIC_DASHBOARD'
    data-track-name={trackName ?? 'Sidebar_Nav'}
  >
    <span className={disabled ? 'text-xyne-gray-300' : 'text-xyne-gray-500'}>{icon}</span>
    {label}
  </Button>
);

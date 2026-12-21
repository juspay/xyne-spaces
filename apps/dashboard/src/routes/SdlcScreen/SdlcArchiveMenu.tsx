import type { ReactElement } from 'react';
import { ArchiveRestore, ArchiveX, Ellipsis } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { Button } from '@/components/ui/Button';

/** Archive/restore for a Hub Knowledge document or a Wiki page. Admins only. */
export function SdlcArchiveMenu(props: {
  title: string;
  archived: boolean;
  trackingScope: 'Wiki' | 'HubKnowledge';
  className?: string;
  /** Set both to open it from outside, a right-click on the row for one. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onToggle: (archived: boolean) => void;
}): ReactElement {
  return (
    <DropdownMenu
      // Passed only when set: the menu's props do not take an explicit undefined.
      {...(props.open !== undefined && { open: props.open })}
      {...(props.onOpenChange && { onOpenChange: props.onOpenChange })}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant='ghost'
          size='iconSm'
          type='button'
          // The row and the card both open the document on click.
          onClick={event => event.stopPropagation()}
          aria-label={`${props.archived ? 'Restore' : 'Archive'} ${props.title}`}
          data-track-category='SdlcHub'
          data-track-name={`${props.trackingScope}ArchiveMenuOpened`}
          className={props.className}
        >
          <Ellipsis size={16} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' sideOffset={6}>
        <DropdownMenuItem
          onClick={event => {
            event.stopPropagation();
            props.onToggle(!props.archived);
          }}
          data-track-category='SdlcHub'
          data-track-name={`${props.trackingScope}${props.archived ? 'Restored' : 'Archived'}`}
        >
          {props.archived ? <ArchiveRestore size={15} /> : <ArchiveX size={15} />}
          {props.archived ? 'Restore' : 'Archive'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

import { DropdownMenuContent } from './dropdown-menu-content';
import { DropdownMenuItem, DropdownMenuSeparator } from './dropdown-menu-item';
import { DropdownMenuRoot, DropdownMenuTrigger } from './dropdown-menu';

/**
 * A menu that grows out of its trigger. Compose it from its parts:
 * `DropdownMenu.Trigger`, `DropdownMenu.Content`, `DropdownMenu.Item`,
 * `DropdownMenu.Separator`. See `DropdownMenuRoot` for the whole picture.
 */
export const DropdownMenu = Object.assign(DropdownMenuRoot, {
  Trigger: DropdownMenuTrigger,
  Content: DropdownMenuContent,
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
});

export type { MenuAlign } from './placement';
export { useRunAfterClose } from './motion';

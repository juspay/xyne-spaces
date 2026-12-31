import { DialogRoot } from './dialog';
import { DialogParts } from './parts';

export const Dialog = Object.assign(DialogRoot, DialogParts);

export type { DialogProps } from './dialog';
export type { DialogActionProps, DialogActionTone, DialogFieldProps } from './parts';
export { useDialog } from './context';

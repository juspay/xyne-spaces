import type * as React from 'react';
import { Input } from '@xyne/ui/components/input';

// The look is @xyne/ui's: this wrapper keeps the dashboard's import path, default export and InputProps, and
// adds nothing. Heights come from the package's size prop (xs 24, sm 28, default 32, lg 36, xl 40).
export type InputProps = React.ComponentProps<typeof Input>;

export default Input;

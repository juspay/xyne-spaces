import { WheelColumn, WheelPickerRoot } from './wheel-picker';

/** Rolling wheels for picking from lists. See `WheelPickerRoot`. */
export const WheelPicker = Object.assign(WheelPickerRoot, { Column: WheelColumn });

export { WHEEL_HEIGHT } from './geometry';

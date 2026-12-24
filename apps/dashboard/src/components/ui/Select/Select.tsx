import { cn } from '../../../utils/classNames';
import * as React from 'react';
import {
  Select as UiSelect,
  SelectContent as UiSelectContent,
  SelectItem as UiSelectItem,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger as UiSelectTrigger,
  SelectValue,
} from '@xyne/ui/components/select';

import { useOverlayFocusHandoff } from '../dropdown-menu';
import { useTrackedItem, useTrackedTrigger } from './selectTracking';
import { useDistinctValueChange } from './selectValueGuard';

/**
 * The dashboard's Select, drawn with `@xyne/ui`'s Select (Base UI). The package carries the look; this
 * file carries logic only. The call-site API of the Radix version it replaced is unchanged: `value` and
 * `onValueChange` are plain strings, an empty string shows the placeholder, and the trigger shows the
 * chosen item's own content. Focus goes to a dialog that an item opens (see `useOverlayFocusHandoff`).
 */

interface ItemEntry {
  value: string;
  label: React.ReactNode;
}

/**
 * Base UI shows the raw value in a closed trigger unless the root knows each item's label, while
 * Radix read it from the selected item's text. Collect the label of every `SelectItem` in the
 * children so call sites don't have to pass `items`. An item wrapped inside another component
 * can't be seen from here and falls back to its raw value.
 */
function collectItems(node: React.ReactNode, out: ItemEntry[] = []): ItemEntry[] {
  React.Children.forEach(node, child => {
    if (!React.isValidElement(child)) return;
    const props = child.props as { value?: unknown; children?: React.ReactNode };
    if (child.type === SelectItem) {
      if (typeof props.value === 'string') out.push({ value: props.value, label: props.children });
      return;
    }
    if (props.children !== undefined) collectItems(props.children, out);
  });
  return out;
}

/** Bivariant, as Radix' method signature was: lets a call site narrow `value` to a string union. */
type Callback<A> = { bivarianceHack(arg: A): void }['bivarianceHack'];

interface SelectProps {
  children?: React.ReactNode;
  value?: string;
  defaultValue?: string;
  onValueChange?: Callback<string>;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: Callback<boolean>;
  disabled?: boolean;
  required?: boolean;
  name?: string;
}

const SelectHandoffContext = React.createContext<ReturnType<typeof useOverlayFocusHandoff> | null>(
  null,
);

function Select({
  children,
  value,
  defaultValue,
  onValueChange,
  open,
  defaultOpen,
  onOpenChange,
  disabled,
  required,
  name,
}: SelectProps) {
  const items = collectItems(children);
  const changed = useDistinctValueChange(value, defaultValue, onValueChange);
  // Remembers which dialogs were up when the select opened, so SelectContent can leave focus with a
  // dialog the chosen item opened.
  const handoff = useOverlayFocusHandoff();
  const { onOpenChange: noteOpened } = handoff;
  // A select opened by its parent (controlled `open`) never calls onOpenChange(true).
  React.useEffect(() => {
    if (open) noteOpened(true);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <SelectHandoffContext.Provider value={handoff}>
      <UiSelect
        items={items}
        {...(value !== undefined && { value: value === '' ? null : value })}
        {...(defaultValue !== undefined && {
          defaultValue: defaultValue === '' ? null : defaultValue,
        })}
        onValueChange={next => changed(typeof next === 'string' ? next : '')}
        {...(open !== undefined && { open })}
        {...(defaultOpen !== undefined && { defaultOpen })}
        onOpenChange={(next: boolean) => {
          handoff.onOpenChange(next);
          onOpenChange?.(next);
        }}
        {...(disabled !== undefined && { disabled })}
        {...(required !== undefined && { required })}
        {...(name !== undefined && { name })}
      >
        {children}
      </UiSelect>
    </SelectHandoffContext.Provider>
  );
}

type TriggerProps = Omit<React.ComponentProps<typeof UiSelectTrigger>, 'size'> & {
  /** `lg` (36px) is the dashboard's usual trigger, so it is the default here. */
  size?: React.ComponentProps<typeof UiSelectTrigger>['size'];
};

function SelectTrigger({ size = 'lg', ...props }: TriggerProps) {
  // A tracked trigger reports itself on a touch tap only, as the Radix one did (see selectTracking).
  return <UiSelectTrigger size={size} {...useTrackedTrigger(props)} />;
}

/** A tracked row reports a real click or tap; the click Base UI makes after a drag-release is ignored. */
function SelectItem(props: React.ComponentProps<typeof UiSelectItem>) {
  return <UiSelectItem {...useTrackedItem(props)} />;
}

type ContentProps = React.ComponentProps<typeof UiSelectContent>;

function SelectContent({ finalFocus, className, ...props }: ContentProps) {
  const handoff = React.useContext(SelectHandoffContext);
  return (
    <UiSelectContent
      finalFocus={closeType => {
        const chosen = typeof finalFocus === 'function' ? finalFocus(closeType) : finalFocus;
        if (chosen === false) return false;
        const event = new Event('select.closeAutoFocus', { cancelable: true });
        handoff?.onCloseAutoFocus(event);
        if (event.defaultPrevented) return false;
        if (chosen !== null && typeof chosen === 'object' && 'current' in chosen)
          return chosen.current;
        return chosen ?? true;
      }}
      // Fixed, not absolute: see SelectParts.
      positionMethod='fixed'
      // A Radix modal underneath sets pointer-events: none on the body, which a portalled list inherits.
      className={state =>
        cn('pointer-events-auto', typeof className === 'function' ? className(state) : className)
      }
      {...props}
    />
  );
}

export {
  Select,
  SelectContent,
  SelectItem,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};

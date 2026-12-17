import * as React from 'react';
import {
  Select as UiSelect,
  SelectContent as UiSelectContent,
  SelectItem as UiSelectItem,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator as UiSelectSeparator,
  SelectTrigger as UiSelectTrigger,
  SelectValue as UiSelectValue,
} from '@xyne/ui/components/select';

import { cn } from '../../../utils/classNames';

/**
 * The dashboard's Select, drawn with `@xyne/ui`'s Select (Base UI). The call-site API of the
 * Radix version it replaced is unchanged: `value` and `onValueChange` are plain strings, an
 * empty string shows the placeholder, and the trigger shows the chosen item's own content.
 * Today's look (6px corners, 36px trigger, bordered list, list below the trigger) is kept here,
 * and the package file stays stock.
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
  return (
    <UiSelect
      items={items}
      {...(value !== undefined && { value: value === '' ? null : value })}
      {...(defaultValue !== undefined && {
        defaultValue: defaultValue === '' ? null : defaultValue,
      })}
      onValueChange={next => onValueChange?.(typeof next === 'string' ? next : '')}
      {...(open !== undefined && { open })}
      {...(defaultOpen !== undefined && { defaultOpen })}
      {...(onOpenChange !== undefined && { onOpenChange: (next: boolean) => onOpenChange(next) })}
      {...(disabled !== undefined && { disabled })}
      {...(required !== undefined && { required })}
      {...(name !== undefined && { name })}
    >
      {children}
    </UiSelect>
  );
}

function SelectValue({ ...props }: React.ComponentProps<typeof UiSelectValue>) {
  return <UiSelectValue {...props} />;
}

function SelectTrigger({
  className,
  size = 'default',
  ...props
}: Omit<React.ComponentProps<typeof UiSelectTrigger>, 'className'> & { className?: string }) {
  return (
    <UiSelectTrigger
      size={size}
      className={cn(
        'gap-2 rounded-md px-3 py-2 transition-[color,box-shadow] data-[size=default]:h-9 data-[size=sm]:h-8 data-[size=sm]:rounded-md',
        'dark:bg-transparent dark:hover:bg-transparent',
        '*:data-[slot=select-value]:flex-none [&_svg]:opacity-50',
        className,
      )}
      {...props}
    />
  );
}

type ContentProps = React.ComponentProps<typeof UiSelectContent>;

function SelectContent({
  className,
  children,
  position = 'popper',
  showScrollButtons = true,
  header,
  ...props
}: Omit<ContentProps, 'alignItemWithTrigger' | 'className'> & {
  className?: string;
  /** Radix' `position`: `popper` opens below the trigger (the default), `item-aligned` over it. */
  position?: 'popper' | 'item-aligned';
  showScrollButtons?: boolean;
  /** Content kept above the items while they scroll, for example a search input. */
  header?: React.ReactNode;
}) {
  return (
    <UiSelectContent
      alignItemWithTrigger={position === 'item-aligned'}
      positionerProps={{ className: 'z-70' }}
      className={cn(
        'max-h-[300px] w-auto min-w-[max(8rem,calc(var(--anchor-width)+2px))] rounded-md border ring-0',
        // Midnight's global listbox rule paints the list #1a1a1a / #374151; the Base UI popup is the
        // element around it, so it takes the same colours to keep today's look (decision pending).
        'in-data-[theme=midnight]:border-[#374151] in-data-[theme=midnight]:bg-[#1a1a1a]',
        !showScrollButtons &&
          '[&_[data-slot=select-scroll-down-button]]:hidden [&_[data-slot=select-scroll-up-button]]:hidden',
        className,
      )}
      {...props}
    >
      {header !== undefined && <div className='sticky top-0 z-10 bg-popover'>{header}</div>}
      <div className='p-1'>{children}</div>
    </UiSelectContent>
  );
}

function SelectItem({
  className,
  ...props
}: Omit<React.ComponentProps<typeof UiSelectItem>, 'className'> & { className?: string }) {
  return (
    <UiSelectItem
      className={cn(
        'gap-2 rounded-sm py-1.5 pl-2 pr-8 [&_svg:not([class*="text-"])]:text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

const SelectSeparator = UiSelectSeparator;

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

import { cn } from '../../../utils/classNames';
import * as React from 'react';
import { Select as BaseSelect } from '@base-ui/react/select';
import { Select as UiSelect, SelectContent } from '@xyne/ui/components/select';
import { useOverlayFocusHandoff } from '../dropdown-menu';
import { useTrackedItem, useTrackedTrigger } from './selectTracking';
import { useDistinctValueChange } from './selectValueGuard';

/**
 * Radix-shaped parts (`Root`, `Trigger`, `Value`, `Icon`, `Portal`, `Content`, `Viewport`, `Item`,
 * `ItemText`, `ItemIndicator`) drawn with `@xyne/ui`'s Select (Base UI). The call sites that composed
 * `@radix-ui/react-select` directly keep their own trigger and item markup and only change the import;
 * the list surface (card, corners, border, shadow, 4px inset, 300px max) comes from the package.
 */

interface PartsContext {
  container: React.MutableRefObject<HTMLElement | null | undefined>;
  handoff: ReturnType<typeof useOverlayFocusHandoff>;
}
const Ctx = React.createContext<PartsContext | null>(null);
const useParts = (): PartsContext => {
  const ctx = React.useContext(Ctx);
  if (!ctx) throw new Error('Select parts must be rendered inside Select.Root');
  return ctx;
};

interface ItemEntry {
  value: string;
  label: React.ReactNode;
}

/** Base UI shows the raw value in a closed trigger unless the root knows each item's label. */
function collectItems(node: React.ReactNode, out: ItemEntry[] = []): ItemEntry[] {
  React.Children.forEach(node, child => {
    if (!React.isValidElement(child)) return;
    const props = child.props as { value?: unknown; children?: React.ReactNode };
    if (child.type === Item) {
      const texts: React.ReactNode[] = [];
      const find = (n: React.ReactNode): void =>
        React.Children.forEach(n, c => {
          if (!React.isValidElement(c)) return;
          const p = c.props as { children?: React.ReactNode };
          if (c.type === ItemText) texts.push(p.children);
          else if (p.children !== undefined) find(p.children);
        });
      find(props.children);
      if (typeof props.value === 'string')
        out.push({ value: props.value, label: texts.length > 0 ? texts[0] : props.children });
      return;
    }
    if (props.children !== undefined) collectItems(props.children, out);
  });
  return out;
}

export interface RootProps {
  children?: React.ReactNode;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  required?: boolean;
  name?: string;
}

export function Root({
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
}: RootProps): React.ReactElement {
  const container = React.useRef<HTMLElement | null | undefined>(undefined);
  const handoff = useOverlayFocusHandoff();
  const changed = useDistinctValueChange(value, defaultValue, onValueChange);
  const { onOpenChange: noteOpened } = handoff;
  React.useEffect(() => {
    if (open) noteOpened(true);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const ctx = React.useMemo(() => ({ container, handoff }), [handoff]);
  return (
    <Ctx.Provider value={ctx}>
      <UiSelect
        items={collectItems(children)}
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
    </Ctx.Provider>
  );
}

export const Trigger = (
  props: React.ComponentProps<typeof BaseSelect.Trigger>,
): React.ReactElement => <BaseSelect.Trigger {...useTrackedTrigger(props)} />;
export const Value = (props: React.ComponentProps<typeof BaseSelect.Value>): React.ReactElement => (
  <BaseSelect.Value {...props} />
);
export const Icon = (props: React.ComponentProps<typeof BaseSelect.Icon>): React.ReactElement => (
  <BaseSelect.Icon {...props} />
);
export const ItemText = (
  props: React.ComponentProps<typeof BaseSelect.ItemText>,
): React.ReactElement => <BaseSelect.ItemText {...props} />;
export const ItemIndicator = (
  props: React.ComponentProps<typeof BaseSelect.ItemIndicator>,
): React.ReactElement => <BaseSelect.ItemIndicator {...props} />;
export const Item = (props: React.ComponentProps<typeof BaseSelect.Item>): React.ReactElement => (
  <BaseSelect.Item {...useTrackedItem(props)} />
);

/** The package content portals itself; the container the site asked for is handed to it. */
export function Portal({
  children,
  container,
}: {
  children?: React.ReactNode;
  container?: HTMLElement | null | undefined;
}): React.ReactElement {
  const ctx = useParts();
  ctx.container.current = container ?? undefined;
  return <>{children}</>;
}

/** The package list already carries the 4px inset, so a bare `p-1` Viewport adds nothing. */
export function Viewport({
  className,
  children,
}: {
  className?: string;
  children?: React.ReactNode;
}): React.ReactElement {
  const rest = (className ?? '')
    .split(/\s+/)
    .filter(c => c && c !== 'p-1')
    .join(' ');
  return rest ? <div className={rest}>{children}</div> : <>{children}</>;
}

type PackageContentProps = React.ComponentProps<typeof SelectContent>;

export interface ContentProps {
  children?: React.ReactNode;
  className?: string;
  /** Radix `popper` positioning is the package's only mode. */
  position?: 'popper' | 'item-aligned';
  side?: PackageContentProps['side'];
  align?: PackageContentProps['align'];
  sideOffset?: number;
  alignOffset?: number;
}

export function Content({ position, children, ...props }: ContentProps): React.ReactElement {
  void position;
  const ctx = useParts();
  return (
    <SelectContent
      {...(ctx.container.current && { container: ctx.container.current })}
      finalFocus={() => {
        const event = new Event('select.closeAutoFocus', { cancelable: true });
        ctx.handoff.onCloseAutoFocus(event);
        return !event.defaultPrevented;
      }}
      // Fixed, not absolute: Base UI first lays the list out at a half-screen offset, and on a phone that
      // overflow stretches the layout viewport (the list then opens 1500px wide, below the screen).
      positionMethod='fixed'
      {...props}
      // A Radix modal underneath sets pointer-events: none on the body, which a portalled list inherits.
      className={cn('pointer-events-auto', props.className)}
    >
      {children}
    </SelectContent>
  );
}

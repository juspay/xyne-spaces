import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { PlusDefault } from '@xyne/icons';
import { Button } from '@/components/ui/Button/index';
import { Popover } from '@/components/ui/Popover';
import { Tooltip } from '@/components/ui/Tooltip/Tooltip';
import { McpLogo } from './mcp/McpLogo';

/** "3 of 41 tools" / "All 12 tools": how much of a group the agent was given. */
export function toolCountMeta(picked: number, total: number): string {
  if (total > 0 && picked === total) return `All ${total} ${total === 1 ? 'tool' : 'tools'}`;
  return `${picked} of ${total} ${total === 1 ? 'tool' : 'tools'}`;
}

/** One thing added to a property, shown as a chip that opens to its details. */
export interface CapabilityItem {
  key: string;
  name: string;
  /** An app's logo; without one the chip shows the property's icon. */
  iconType?: string;
  description?: string;
  /** e.g. "3 of 65 tools", shown on the chip. */
  meta?: string;
  /** The tools it was given, listed when the chip is opened. */
  tools?: readonly { key: string; name: string; description?: string }[];
  /** Reopens the picker on this item, e.g. "Change tools". */
  edit?: { label: string; onClick: () => void };
}

interface PropertyRowProps {
  icon: ReactNode;
  label: string;
  /** What the property is for, on hover over its label. */
  hint: string;
  children: ReactNode;
  /** Under the value: errors, suggestions. */
  below?: ReactNode;
}

/** A label on the left and its value on the right, like a page's properties. */
export function PropertyRow({
  icon,
  label,
  hint,
  children,
  below,
}: PropertyRowProps): ReactElement {
  return (
    <div className='flex w-full flex-col gap-1'>
      <div className='flex w-full items-start gap-4'>
        <Tooltip side='top' content={hint}>
          <span className='flex h-8 w-36 shrink-0 cursor-default items-center gap-2 text-sm leading-5 text-foreground'>
            <span className='flex size-4 items-center text-muted-foreground' aria-hidden>
              {icon}
            </span>
            {label}
          </span>
        </Tooltip>
        <div className='flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1.5'>{children}</div>
      </div>
      {below && <div className='flex flex-col gap-2 pl-40'>{below}</div>}
    </div>
  );
}

function ItemChip({
  item,
  icon,
  onRemove,
  trackName,
}: {
  item: CapabilityItem;
  icon: ReactNode;
  onRemove: () => void;
  trackName: string;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const { edit } = item;
  const run = (action: () => void): void => {
    setOpen(false);
    action();
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side='bottom'
      align='start'
      sideOffset={6}
      className='w-80 rounded-2xl p-0'
      trigger={
        <button
          type='button'
          data-track-category='Claw Agents'
          data-track-name={`${trackName} (open item)`}
          className='flex h-8 max-w-full items-center gap-1.5 rounded-lg border border-border bg-card pl-1.5 pr-2.5 text-sm leading-5 transition-colors hover:bg-muted/60 data-[state=open]:bg-muted'
        >
          {item.iconType ? (
            <McpLogo type={item.iconType} name={item.name} size='xs' />
          ) : (
            <span
              className='flex size-5 items-center justify-center text-muted-foreground'
              aria-hidden
            >
              {icon}
            </span>
          )}
          <span className='truncate font-medium text-foreground'>{item.name}</span>
          {item.meta && <span className='shrink-0 text-xs text-muted-foreground'>{item.meta}</span>}
        </button>
      }
    >
      <div className='flex flex-col'>
        <div className='flex flex-col gap-0.5 px-4 pb-3 pt-3.5'>
          <p className='text-sm font-semibold leading-5 text-foreground'>{item.name}</p>
          {(item.meta ?? item.description) && (
            <p className='line-clamp-3 text-xs leading-4 text-muted-foreground'>
              {item.meta ?? item.description}
            </p>
          )}
        </div>
        {item.tools && item.tools.length > 0 && (
          <ul className='max-h-60 overflow-y-auto border-t border-border px-2 py-1.5'>
            {item.tools.map(tool => (
              <li key={tool.key} className='flex flex-col px-2 py-1.5'>
                <span className='text-sm leading-5 text-foreground'>{tool.name}</span>
                {tool.description && (
                  <span
                    className='line-clamp-1 text-xs leading-4 text-muted-foreground'
                    title={tool.description}
                  >
                    {tool.description}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className='flex items-center justify-end gap-2 border-t border-border px-3 py-2.5'>
          <Button
            variant='ghost'
            size='sm'
            onClick={() => run(onRemove)}
            data-track-category='Claw Agents'
            data-track-name={`${trackName} (remove item)`}
          >
            Remove
          </Button>
          {edit && (
            <Button
              variant='outline'
              size='sm'
              onClick={() => run(edit.onClick)}
              data-track-category='Claw Agents'
              data-track-name={`${trackName} (edit item)`}
            >
              {edit.label}
            </Button>
          )}
        </div>
      </div>
    </Popover>
  );
}

interface CapabilitySectionProps {
  icon: ReactNode;
  title: string;
  hint: string;
  /** The + button's name, e.g. "Add MCP connector". It opens the picker. */
  addLabel: string;
  onAdd: () => void;
  trackName: string;
  /** The value while nothing is added, e.g. "Choose apps, like GitHub or Jira". */
  emptyLabel: string;
  items: readonly CapabilityItem[];
  onRemove: (item: CapabilityItem) => void;
  /** Show the row while it is empty. An empty row that is not shown renders only its picker. */
  shown?: boolean | undefined;
  /** Each new value opens the picker, e.g. when the kind is picked from the form's add menu. */
  openSignal?: number | undefined;
  /** After the + button, e.g. "Suggest MCPs". */
  headerAction?: ReactNode;
  /** Under the value: suggestions and notes. */
  below?: ReactNode;
  /** The picker dialog. */
  children?: ReactNode;
}

/**
 * One "what it can use" property of an agent: what is added sits in chips, each saying how
 * many of its tools are on and opening to name them, so three of forty never reads as forty.
 */
export function CapabilitySection({
  icon,
  title,
  hint,
  addLabel,
  onAdd,
  trackName,
  emptyLabel,
  items,
  onRemove,
  shown = true,
  openSignal = 0,
  headerAction,
  below,
  children,
}: CapabilitySectionProps): ReactElement {
  const onAddRef = useRef(onAdd);
  onAddRef.current = onAdd;
  useEffect(() => {
    if (openSignal) onAddRef.current();
  }, [openSignal]);

  if (!shown && items.length === 0) return <>{children}</>;

  return (
    <PropertyRow icon={icon} label={title} hint={hint} below={below}>
      {items.map(item => (
        <ItemChip
          key={item.key}
          item={item}
          icon={icon}
          onRemove={() => onRemove(item)}
          trackName={trackName}
        />
      ))}
      {items.length === 0 ? (
        <button
          type='button'
          onClick={onAdd}
          data-track-category='Claw Agents'
          data-track-name={`${trackName} (empty)`}
          className='-ml-2 rounded-lg px-2 py-1.5 text-sm leading-5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
        >
          {emptyLabel}
        </button>
      ) : (
        <button
          type='button'
          onClick={onAdd}
          aria-label={addLabel}
          title={addLabel}
          data-track-category='Claw Agents'
          data-track-name={trackName}
          className='flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
        >
          <PlusDefault className='size-4' aria-hidden />
        </button>
      )}
      {headerAction}
      {children}
    </PropertyRow>
  );
}

/** "Suggested:" followed by the section's suggestion chips. */
export function SuggestedRow({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className='flex flex-wrap items-center gap-2'>
      <span className='text-xs text-muted-foreground'>Suggested:</span>
      {children}
    </div>
  );
}

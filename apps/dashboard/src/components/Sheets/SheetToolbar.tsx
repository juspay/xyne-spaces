import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  Baseline,
  Bold,
  ChartColumn,
  Check,
  ChevronDown,
  Ellipsis,
  Grid2x2,
  Hash,
  Italic,
  ListChecks,
  ListFilter,
  Lock,
  MessageSquare,
  PaintBucket,
  Paintbrush,
  Redo2,
  StickyNote,
  Strikethrough,
  Table2,
  TableCellsMerge,
  TextAlignStart,
  TextWrap,
  Type,
  Underline,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import type { CellStyle } from '@xyne-sheets/core';
import { Formatting, type StylePatch } from '@xyne-sheets/model';
import {
  BORDERS,
  FONT_SIZES,
  NUMBER_FORMATS,
  type Command,
  type IconName,
  type Shell,
} from '@xyne-sheets/react';
import { Button } from '../ui/Button';
import Tooltip from '../ui/Tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { cn } from '../../utils/classNames';

const ICONS: Partial<Record<IconName, LucideIcon>> = {
  merge: TableCellsMerge,
  filter: ListFilter,
  chart: ChartColumn,
  comment: MessageSquare,
  validation: ListChecks,
  rules: Paintbrush,
  lock: Lock,
  pivot: Table2,
  note: StickyNote,
};

const ORDER: IconName[] = [
  'filter',
  'chart',
  'comment',
  'validation',
  'rules',
  'lock',
  'pivot',
  'note',
];

const FEATURE_TIPS: Partial<Record<IconName, string>> = {
  chart: 'Insert a chart of the selection',
  pivot: 'Summarise the selection in a pivot table',
  comment: 'Comments on this sheet',
  validation: 'Restrict what cells can hold',
  rules: 'Conditional formatting',
  lock: 'Protected ranges',
};

const ALIGNS: [label: string, patch: StylePatch, on: (s: CellStyle) => boolean][] = [
  ['Left', { align: 'left' }, s => s.align === 'left'],
  ['Center', { align: 'center' }, s => s.align === 'center'],
  ['Right', { align: 'right' }, s => s.align === 'right'],
  ['Top', { valign: 'top' }, s => s.valign === 'top'],
  ['Middle', { valign: 'middle' }, s => s.valign === 'middle'],
  ['Bottom', { valign: 'bottom' }, s => s.valign === 'bottom'],
];

interface Tool {
  key: string;
  group: number;
  width: number;
  bar: ReactNode;
  menu: ReactNode;
}

const track = (name: string): Record<string, string> => ({
  'data-track-category': 'SHEET',
  'data-track-name': name,
});

const Tick = ({ on }: { on: boolean }): ReactElement => (
  <Check size={14} className={cn('shrink-0', !on && 'invisible')} />
);

const IconTool = ({
  label,
  icon: Icon,
  pressed,
  disabled,
  badge,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  pressed?: boolean;
  disabled?: boolean;
  badge?: number;
  onClick: () => void;
}): ReactElement => (
  <Tooltip content={label}>
    <Button
      variant='ghost'
      size='iconSm'
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn('relative', pressed && 'bg-accent')}
      {...track(`Sheet_${label.replace(/\W+/g, '_')}`)}
    >
      <Icon size={16} />
      {!!badge && (
        <span className='absolute -right-0.5 -top-0.5 flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-4 text-white'>
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </Button>
  </Tooltip>
);

/** A toolbar control that opens a list. In the More menu the same list is a sub-menu. */
const PickTool = ({
  label,
  trigger,
  width,
  children,
}: {
  label: string;
  trigger: ReactNode;
  width?: string;
  children: ReactNode;
}): ReactElement => (
  <DropdownMenu>
    <Tooltip content={label}>
      <DropdownMenuTrigger asChild>
        <Button
          variant='ghost'
          size='sm'
          aria-label={label}
          className={cn('gap-1 px-2 font-normal', width)}
          {...track(`Sheet_Open_${label.replace(/\W+/g, '_')}`)}
        >
          {trigger}
          <ChevronDown size={14} className='shrink-0 opacity-60' />
        </Button>
      </DropdownMenuTrigger>
    </Tooltip>
    <DropdownMenuContent align='start' className='max-h-80 overflow-y-auto'>
      {children}
    </DropdownMenuContent>
  </DropdownMenu>
);

/** One row of icon buttons; what does not fit goes into a More menu. */
export const SheetToolbar = ({ shell }: { shell: Shell }): ReactElement => {
  const { ctx } = shell;
  const fmt = ctx.wb.use(Formatting);
  const style: CellStyle = fmt.getStyle(ctx.sheetId, ctx.active.row, ctx.active.col) ?? {};
  const apply = (patch: StylePatch): void => {
    fmt.setStyle(ctx.sheetId, ctx.range, patch);
    ctx.focusGrid();
  };
  const color = useRef<HTMLInputElement>(null);
  const fill = useRef<HTMLInputElement>(null);

  const commands = shell.menus.flatMap(m => m.items).filter(c => c.icon && !c.disabled);
  const featureTool = (c: Command, group: number): Tool => {
    const label = FEATURE_TIPS[c.icon!] ?? c.label;
    return {
      key: `${c.menu}/${c.label}`,
      group,
      width: 34,
      bar: (
        <IconTool
          label={label}
          icon={ICONS[c.icon!] ?? ListChecks}
          {...(c.checked !== undefined ? { pressed: c.checked } : {})}
          {...(c.badge !== undefined ? { badge: c.badge } : {})}
          onClick={() => c.run()}
        />
      ),
      menu: (
        <DropdownMenuItem
          onSelect={() => c.run()}
          {...track(`Sheet_More_${c.label.replace(/\W+/g, '_')}`)}
        >
          {(() => {
            const Icon = ICONS[c.icon!] ?? ListChecks;
            return <Icon size={16} />;
          })()}
          {label}
        </DropdownMenuItem>
      ),
    };
  };
  const toggle = (
    key: 'bold' | 'italic' | 'underline' | 'strike' | 'wrap',
    label: string,
    icon: LucideIcon,
    group: number,
  ): Tool => {
    const on = !!style[key];
    const run = (): void => apply({ [key]: !on });
    const Icon = icon;
    return {
      key,
      group,
      width: 34,
      bar: <IconTool label={label} icon={icon} pressed={on} onClick={run} />,
      menu: (
        <DropdownMenuItem onSelect={run} {...track(`Sheet_More_${key}`)}>
          <Icon size={16} />
          <span className='flex-1'>{label}</span>
          <Tick on={on} />
        </DropdownMenuItem>
      ),
    };
  };
  const pick = (
    key: string,
    group: number,
    width: number,
    label: string,
    Icon: LucideIcon,
    trigger: ReactNode,
    items: ReactNode,
    triggerWidth?: string,
  ): Tool => ({
    key,
    group,
    width,
    bar: (
      <PickTool label={label} trigger={trigger} {...(triggerWidth ? { width: triggerWidth } : {})}>
        {items}
      </PickTool>
    ),
    menu: (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <Icon size={16} />
          {label}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className='max-h-80 overflow-y-auto'>
          {items}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    ),
  });
  const colorTool = (
    key: 'color' | 'fill',
    label: string,
    icon: LucideIcon,
    group: number,
  ): Tool => {
    const open = (): void => (key === 'color' ? color : fill).current?.click();
    const Icon = icon;
    return {
      key,
      group,
      width: 34,
      bar: <IconTool label={label} icon={icon} onClick={open} />,
      menu: (
        <DropdownMenuItem onSelect={open} {...track(`Sheet_More_${key}`)}>
          <Icon size={16} />
          {label}
        </DropdownMenuItem>
      ),
    };
  };

  const numFmt = style.numFmt ?? '';
  const fmtName = NUMBER_FORMATS.find(([, code]) => code === numFmt)?.[0] ?? 'Custom';
  const size = style.fontSize ?? 10;
  const mergeCmd = commands.find(c => c.icon === 'merge');

  const tools: Tool[] = ctx.readOnly
    ? commands.map(c => featureTool(c, 0))
    : [
        {
          key: 'undo',
          group: 0,
          width: 34,
          bar: (
            <IconTool
              label='Undo (Ctrl+Z)'
              icon={Undo2}
              disabled={!ctx.wb.canUndo}
              onClick={() => (ctx.wb.undo(), ctx.focusGrid())}
            />
          ),
          menu: (
            <DropdownMenuItem
              disabled={!ctx.wb.canUndo}
              onSelect={() => ctx.wb.undo()}
              {...track('Sheet_More_Undo')}
            >
              <Undo2 size={16} />
              Undo
            </DropdownMenuItem>
          ),
        },
        {
          key: 'redo',
          group: 0,
          width: 34,
          bar: (
            <IconTool
              label='Redo (Ctrl+Y)'
              icon={Redo2}
              disabled={!ctx.wb.canRedo}
              onClick={() => (ctx.wb.redo(), ctx.focusGrid())}
            />
          ),
          menu: (
            <DropdownMenuItem
              disabled={!ctx.wb.canRedo}
              onSelect={() => ctx.wb.redo()}
              {...track('Sheet_More_Redo')}
            >
              <Redo2 size={16} />
              Redo
            </DropdownMenuItem>
          ),
        },
        pick(
          'numfmt',
          1,
          128,
          'Number format',
          Hash,
          <span className='truncate'>{fmtName}</span>,
          NUMBER_FORMATS.map(([name, code]) => (
            <DropdownMenuItem
              key={name}
              onSelect={() => apply({ numFmt: code || null })}
              {...track('Sheet_Number_Format')}
            >
              <Tick on={code === numFmt} />
              {name}
            </DropdownMenuItem>
          )),
          'w-[120px] justify-between',
        ),
        pick(
          'size',
          1,
          60,
          'Font size',
          Type,
          <span className='tabular-nums'>{size}</span>,
          FONT_SIZES.map(n => (
            <DropdownMenuItem
              key={n}
              onSelect={() => apply({ fontSize: n === 10 ? null : n })}
              {...track('Sheet_Font_Size')}
            >
              <Tick on={n === size} />
              {n}
            </DropdownMenuItem>
          )),
        ),
        toggle('bold', 'Bold (Ctrl+B)', Bold, 2),
        toggle('italic', 'Italic (Ctrl+I)', Italic, 2),
        toggle('underline', 'Underline (Ctrl+U)', Underline, 2),
        toggle('strike', 'Strikethrough', Strikethrough, 2),
        colorTool('color', 'Text color', Baseline, 2),
        colorTool('fill', 'Fill color', PaintBucket, 2),
        pick(
          'align',
          3,
          50,
          'Align',
          TextAlignStart,
          <TextAlignStart size={16} />,
          ALIGNS.map(([name, patch, on], i) => (
            <div key={name}>
              {i === 3 && <DropdownMenuSeparator />}
              <DropdownMenuItem
                onSelect={() =>
                  apply(
                    on(style) ? Object.fromEntries(Object.keys(patch).map(k => [k, null])) : patch,
                  )
                }
                {...track(`Sheet_Align_${name}`)}
              >
                <Tick on={on(style)} />
                {name}
              </DropdownMenuItem>
            </div>
          )),
        ),
        toggle('wrap', 'Wrap text', TextWrap, 3),
        pick(
          'borders',
          3,
          50,
          'Borders',
          Grid2x2,
          <Grid2x2 size={16} />,
          BORDERS.map(([value, name]) => (
            <DropdownMenuItem
              key={value}
              onSelect={() => (fmt.setBorders(ctx.sheetId, ctx.range, value), ctx.focusGrid())}
              {...track('Sheet_Borders')}
            >
              {name}
            </DropdownMenuItem>
          )),
        ),
        ...(mergeCmd ? [featureTool({ ...mergeCmd, label: 'Merge or unmerge cells' }, 3)] : []),
        ...commands
          .filter(c => c !== mergeCmd)
          .sort((a, b) => ORDER.indexOf(a.icon!) - ORDER.indexOf(b.icon!))
          .map(c => featureTool(c, 4)),
      ];

  // How many tools fit beside the More button.
  const row = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Infinity);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return (): void => observer.disconnect();
  }, []);
  let used = 0;
  let fit = 0;
  for (const [i, t] of tools.entries()) {
    const sep = i > 0 && t.group !== tools[i - 1]!.group ? 9 : 0;
    const more = i < tools.length - 1 ? 40 : 0;
    if (used + sep + t.width + more > width) break;
    used += sep + t.width;
    fit = i + 1;
  }
  const shown = tools.slice(0, fit);
  const rest = tools.slice(fit);

  return (
    <div
      ref={row}
      role='toolbar'
      aria-label='Formatting'
      className='flex h-10 min-w-0 shrink-0 items-center gap-0.5 px-3'
    >
      {shown.map((t, i) => (
        <div key={t.key} className='flex items-center'>
          {i > 0 && t.group !== shown[i - 1]!.group && <span className='mx-1 h-5 w-px bg-border' />}
          {t.bar}
        </div>
      ))}
      {rest.length > 0 && (
        <DropdownMenu>
          <Tooltip content='More tools'>
            <DropdownMenuTrigger asChild>
              <Button
                variant='ghost'
                size='iconSm'
                aria-label='More tools'
                {...track('Sheet_Open_More_Tools')}
              >
                <Ellipsis size={16} />
              </Button>
            </DropdownMenuTrigger>
          </Tooltip>
          <DropdownMenuContent align='end' className='min-w-48'>
            {rest.map(t => (
              <div key={t.key}>{t.menu}</div>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <input
        ref={color}
        type='color'
        aria-label='Text color'
        className='sr-only'
        tabIndex={-1}
        value={style.color ?? '#1f2328'}
        onChange={e => apply({ color: e.target.value })}
        data-track-category='SHEET'
        data-track-name='Sheet_Text_Color'
      />
      <input
        ref={fill}
        type='color'
        aria-label='Fill color'
        className='sr-only'
        tabIndex={-1}
        value={style.fill ?? '#ffffff'}
        onChange={e => apply({ fill: e.target.value })}
        data-track-category='SHEET'
        data-track-name='Sheet_Fill_Color'
      />
    </div>
  );
};

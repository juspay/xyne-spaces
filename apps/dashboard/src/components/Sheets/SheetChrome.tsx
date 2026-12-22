import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Check, ChevronDown, Download, Plus, Search, Sheet, Upload } from 'lucide-react';

import { Share01, ThreeDotsMenuVertical } from '@xyne/icons';
import { Clipboard } from '@xyne-sheets/model';
import type { Shell } from '@xyne-sheets/react';
import { loadSnapshot, standardCodecs, toSnapshot } from '@xyne-sheets/sheets';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import Input from '../ui/Input';
import Tooltip from '../ui/Tooltip';
import { Popover } from '../ui/Popover';
import AvatarGroup from '../ui/Avatar/AvatarGroup';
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
import { SheetToolbar } from './SheetToolbar';

const headerIconButtonClass =
  'relative flex size-7 shrink-0 items-center justify-center rounded-lg text-foreground transition-colors hover:bg-accent focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring';

const track = (name: string): Record<string, string> => ({
  'data-track-category': 'SHEET',
  'data-track-name': name,
});

/** Keeps keyboard focus on the grid when a menu closes, instead of on its trigger. */
const backToGrid =
  (shell: Shell) =>
  (e: Event): void => {
    e.preventDefault();
    shell.ctx.focusGrid();
  };

export interface HeaderInfo {
  leftSlot: ReactNode;
  title: string;
  onRename: (title: string) => void;
  readOnly: boolean;
  people: { id: string; name: string }[];
  onShare: (() => void) | null;
  /** Connection trouble, shown at the left of the actions. */
  status: ReactNode;
}

type Confirm = { title: string; body: string; action: string; run: () => void } | null;

/** The host-drawn chrome for `<Spreadsheet chrome>`: header, toolbar, formula bar, tabs, menus. */
export const sheetChrome = (
  shell: Shell,
  header: HeaderInfo,
): { top: ReactNode; bottom: ReactNode } => ({
  top: <SheetTop shell={shell} header={header} />,
  bottom: <SheetBottom shell={shell} />,
});

const SheetTop = ({ shell, header }: { shell: Shell; header: HeaderInfo }): ReactElement => {
  const [confirm, setConfirm] = useState<Confirm>(null);
  useEffect(() => {
    if (!shell.error) return;
    toast(shell.error);
    shell.ctx.report(null);
  }, [shell.error, shell.ctx]);
  return (
    <>
      <SheetHeader shell={shell} header={header} onConfirm={setConfirm} />
      {!header.readOnly && <SheetToolbar shell={shell} />}
      <FormulaBar shell={shell} />
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
    </>
  );
};

const ConfirmDialog = ({
  confirm,
  onClose,
}: {
  confirm: Confirm;
  onClose: () => void;
}): ReactElement | null =>
  confirm && (
    <Dialog
      open
      onOpenChange={open => !open && onClose()}
      title={confirm.title}
      className='max-w-sm'
    >
      <div className='flex flex-col gap-4 p-1'>
        <div className='flex flex-col gap-1'>
          <h2 className='text-base font-semibold text-foreground'>{confirm.title}</h2>
          <p className='text-sm text-muted-foreground'>{confirm.body}</p>
        </div>
        <div className='flex justify-end gap-2'>
          <Button variant='outline' size='sm' onClick={onClose} {...track('Sheet_Confirm_Cancel')}>
            Cancel
          </Button>
          <Button
            variant='destructive'
            size='sm'
            onClick={() => (confirm.run(), onClose())}
            {...track(`Sheet_Confirm_${confirm.action}`)}
          >
            {confirm.action}
          </Button>
        </div>
      </div>
    </Dialog>
  );

const extOf = (name: string): string => name.slice(name.lastIndexOf('.')).toLowerCase();

const SheetHeader = ({
  shell,
  header,
  onConfirm,
}: {
  shell: Shell;
  header: HeaderInfo;
  onConfirm: (c: Confirm) => void;
}): ReactElement => {
  const { ctx } = shell;
  const [title, setTitle] = useState(header.title);
  useEffect(() => setTitle(header.title), [header.title]);
  const saveTitle = (): void => {
    const next = title.trim().replace(/\s+/g, ' ');
    if (next && next !== header.title) header.onRename(next);
    else setTitle(header.title);
  };

  const file = useRef<HTMLInputElement>(null);
  const onImport = async (f: File): Promise<void> => {
    try {
      const codec = standardCodecs.find(c => c.read && c.extensions.includes(extOf(f.name)));
      if (!codec?.read) throw new Error('this file type is not supported');
      loadSnapshot(ctx.wb, codec.read(new Uint8Array(await f.arrayBuffer()), f.name));
      toast.success(`Imported ${f.name}`);
    } catch (e) {
      toast.error(`Could not import ${f.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const download = (ext: string): void => {
    const codec = standardCodecs.find(c => c.write && c.extensions[0] === ext);
    try {
      if (!codec?.write) throw new Error(`no ${ext} writer`);
      const bytes = codec.write(toSnapshot(ctx.wb));
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: codec.mime }));
      const a = document.createElement('a');
      a.href = url;
      a.download = header.title + ext;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      toast.error(`Could not export: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  // Import and download are drawn here; the rest of the menu bar goes in sub-menus.
  const find = shell.menus.flatMap(m => m.items).find(c => c.label === 'Find and replace');
  const menus = shell.menus.filter(m => m.name !== 'File');

  return (
    <div className='sticky top-0 z-20 flex shrink-0 flex-col bg-background'>
      <div className='flex flex-col px-3 pt-2'>
        <div className='flex h-9 items-center gap-1'>
          <div className='flex min-w-0 flex-1 items-center gap-2 px-3 py-1'>
            {header.leftSlot}
            <Sheet size={16} className='shrink-0 text-foreground' />
            <Input
              type='text'
              aria-label='Sheet title'
              value={title}
              maxLength={200}
              readOnly={header.readOnly}
              onChange={e => setTitle(e.target.value)}
              onBlur={saveTitle}
              onKeyDown={e => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') {
                  setTitle(header.title);
                  ctx.focusGrid();
                }
              }}
              placeholder='Untitled Sheet'
              className={cn(
                'h-auto min-w-0 flex-1 truncate border-none bg-transparent px-0 py-0 text-base font-semibold text-foreground shadow-none focus:ring-0 focus-visible:border-none focus-visible:ring-0',
                header.readOnly && 'cursor-default',
              )}
            />
          </div>
          <div className='flex shrink-0 items-center gap-3'>
            {header.status}
            {header.readOnly && (
              <span className='rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground'>
                View only
              </span>
            )}
            <Popover
              align='end'
              className='w-[260px]'
              trigger={
                <button
                  type='button'
                  className='flex shrink-0 items-center justify-center rounded-lg py-2 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring'
                  aria-label='People in this sheet'
                  {...track('Sheet_Show_People')}
                >
                  <AvatarGroup userIds={header.people.map(p => p.id)} size='sm' count={3} />
                </button>
              }
            >
              <div className='flex flex-col gap-2 text-sm'>
                <span className='text-muted-foreground'>In this sheet now</span>
                {header.people.map(p => (
                  <span key={p.id} className='truncate text-foreground'>
                    {p.name}
                  </span>
                ))}
              </div>
            </Popover>
            {header.onShare && (
              <button
                type='button'
                onClick={header.onShare}
                className={headerIconButtonClass}
                title='Share'
                aria-label='Share'
                data-track-category='SHEET'
                data-track-name='Open_Share_Modal'
              >
                <Share01 size={16} className='shrink-0 opacity-60' />
              </button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type='button'
                  className={headerIconButtonClass}
                  title='More options'
                  aria-label='More options'
                  {...track('Open_Sheet_Menu')}
                >
                  <ThreeDotsMenuVertical size={16} className='shrink-0 opacity-60' />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align='end'
                className='min-w-[200px]'
                onCloseAutoFocus={backToGrid(shell)}
              >
                {!header.readOnly && (
                  <DropdownMenuItem
                    onSelect={() =>
                      onConfirm({
                        title: 'Import a file?',
                        body: 'Importing replaces every sheet in this workbook with the file. This cannot be undone.',
                        action: 'Import',
                        run: () => file.current?.click(),
                      })
                    }
                    {...track('Sheet_Import')}
                  >
                    <Upload size={16} />
                    Import xlsx or csv
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onSelect={() => download('.xlsx')}
                  {...track('Sheet_Download_Xlsx')}
                >
                  <Download size={16} />
                  Download as xlsx
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => download('.csv')}
                  {...track('Sheet_Download_Csv')}
                >
                  <Download size={16} />
                  Download first sheet as csv
                </DropdownMenuItem>
                {find && (
                  <DropdownMenuItem onSelect={() => find.run()} {...track('Sheet_Find')}>
                    <Search size={16} />
                    <span className='flex-1'>Find and replace</span>
                    <span className='text-xs text-muted-foreground'>Ctrl+F</span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                {menus.map(m => (
                  <DropdownMenuSub key={m.name}>
                    <DropdownMenuSubTrigger>{m.name}</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className='max-h-96 min-w-56 overflow-y-auto'>
                      {m.items.map((c, i) => (
                        <DropdownMenuItem
                          key={i}
                          disabled={!!c.disabled}
                          onSelect={() => c.run()}
                          {...track(`Sheet_Menu_${c.label.replace(/\W+/g, '_')}`)}
                        >
                          <Check size={14} className={cn('shrink-0', !c.checked && 'invisible')} />
                          <span className='flex-1'>{c.label}</span>
                          {c.hint && (
                            <span className='text-xs text-muted-foreground'>{c.hint}</span>
                          )}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
      <input
        ref={file}
        type='file'
        hidden
        data-xyne-sheets='file-input'
        accept={standardCodecs
          .filter(c => !!c.read)
          .flatMap(c => c.extensions)
          .join(',')}
        onChange={e => {
          const f = e.target.files?.[0];
          if (f) void onImport(f);
          e.target.value = '';
        }}
      />
    </div>
  );
};

const FormulaBar = ({ shell }: { shell: Shell }): ReactElement => {
  const [draft, setDraft] = useState<string | null>(null);
  const { formula } = shell;
  return (
    <div className='flex h-9 shrink-0 items-center gap-2 border-y border-border px-3'>
      <Input
        variant='flat'
        aria-label='Cell address'
        data-xyne-sheets='name-box'
        spellCheck={false}
        value={draft ?? shell.address}
        onFocus={e => e.target.select()}
        onChange={e => setDraft(e.target.value)}
        onBlur={() => setDraft(null)}
        onKeyDown={e => {
          if (e.key === 'Enter' && shell.jump(e.currentTarget.value)) setDraft(null);
          if (e.key === 'Escape') {
            setDraft(null);
            shell.ctx.focusGrid();
          }
        }}
        className='h-7 w-24 shrink-0 rounded-md px-2 text-xs tabular-nums'
      />
      <span className='text-xs italic text-muted-foreground' aria-hidden='true'>
        fx
      </span>
      <Input
        aria-label='Formula bar'
        data-xyne-sheets='formula-input'
        spellCheck={false}
        readOnly={formula.readOnly}
        value={formula.value}
        onFocus={() => formula.onFocus()}
        onChange={e => formula.onChange(e.target.value)}
        onKeyDown={e => formula.onKeyDown(e)}
        className='h-7 min-w-0 flex-1 border-none bg-transparent px-1 text-sm shadow-none focus-visible:ring-0'
      />
    </div>
  );
};

const SheetBottom = ({ shell }: { shell: Shell }): ReactElement => {
  const { ctx } = shell;
  const { wb, readOnly } = ctx;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);

  const duplicate = (id: string): void => {
    // Contents and formatting; merges, sizes and feature data stay with the original.
    const clip = wb.use(Clipboard);
    const used = wb.usedRange(id);
    const copy = wb.batch(() => {
      const next = wb.addSheet(`${wb.sheetName(id)} copy`, wb.rowCount(id), wb.colCount(id));
      if (used.rows > 0 && used.cols > 0)
        clip.paste(
          next,
          0,
          0,
          clip.copy(id, { r1: 0, c1: 0, r2: used.rows - 1, c2: used.cols - 1 }),
        );
      return next;
    });
    ctx.showSheet(copy);
  };

  return (
    <>
      <div className='flex h-11 shrink-0 items-center gap-1 border-t border-border px-3'>
        {!readOnly && (
          <Tooltip content='Add sheet'>
            <Button
              variant='ghost'
              size='iconSm'
              aria-label='Add sheet'
              onClick={() => ctx.showSheet(wb.addSheet())}
              {...track('Sheet_Add_Tab')}
            >
              <Plus size={16} />
            </Button>
          </Tooltip>
        )}
        <div
          className='no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto'
          role='tablist'
        >
          {wb.sheetIds.map(id => {
            const active = id === ctx.sheetId;
            if (renaming === id)
              return (
                <Input
                  key={id}
                  variant='flat'
                  aria-label='Sheet name'
                  autoFocus
                  defaultValue={wb.sheetName(id)}
                  onFocus={e => e.target.select()}
                  onBlur={e => (
                    wb.renameSheet(id, e.target.value),
                    setRenaming(null),
                    ctx.focusGrid()
                  )}
                  onKeyDown={e => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                    if (e.key === 'Escape') {
                      setRenaming(null);
                      ctx.focusGrid();
                    }
                  }}
                  className='h-8 w-32 shrink-0 text-sm'
                />
              );
            return (
              <div
                key={id}
                className={cn(
                  'flex h-8 shrink-0 items-center rounded-lg text-sm transition-colors',
                  active
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                )}
              >
                <button
                  type='button'
                  role='tab'
                  aria-selected={active}
                  className={cn('h-full whitespace-nowrap px-3', active && !readOnly && 'pr-1')}
                  onClick={() => ctx.showSheet(id)}
                  onDoubleClick={() => !readOnly && setRenaming(id)}
                  data-track-category='SHEET'
                  data-track-name='Sheet_Select_Tab'
                >
                  {wb.sheetName(id)}
                </button>
                {active && !readOnly && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type='button'
                        aria-label={`Options for ${wb.sheetName(id)}`}
                        className='mr-1 flex size-6 items-center justify-center rounded-md hover:bg-accent'
                        {...track('Sheet_Open_Tab_Menu')}
                      >
                        <ChevronDown size={14} />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align='start'
                      side='top'
                      onCloseAutoFocus={e => e.preventDefault()}
                    >
                      <DropdownMenuItem
                        onSelect={() => setRenaming(id)}
                        {...track('Sheet_Rename_Tab')}
                      >
                        Rename
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => duplicate(id)}
                        {...track('Sheet_Duplicate_Tab')}
                      >
                        Duplicate
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        disabled={wb.sheetIds.length < 2}
                        className='text-destructive focus:text-destructive'
                        onSelect={() =>
                          setConfirm({
                            title: `Delete "${wb.sheetName(id)}"?`,
                            body: 'The sheet and everything on it is removed for everyone. You can undo this.',
                            action: 'Delete',
                            run: () => wb.removeSheet(id),
                          })
                        }
                        {...track('Sheet_Delete_Tab')}
                      >
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
            );
          })}
        </div>
        <span className='flex-1' />
        {shell.summary && (
          <span className='shrink-0 whitespace-pre text-xs tabular-nums text-muted-foreground'>
            {shell.summary}
          </span>
        )}
      </div>
      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} />
      <DropdownMenu
        open={!!shell.menuAt && shell.menuItems.length > 0}
        onOpenChange={open => !open && shell.closeMenu()}
      >
        <DropdownMenuTrigger asChild>
          <span
            aria-hidden='true'
            className='pointer-events-none fixed size-0'
            style={{ left: shell.menuAt?.x ?? 0, top: shell.menuAt?.y ?? 0 }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align='start'
          className='min-w-48'
          onCloseAutoFocus={backToGrid(shell)}
        >
          {shell.menuItems.map(m => (
            <DropdownMenuItem
              key={m.label}
              onSelect={() => m.run()}
              {...track(`Sheet_Context_${m.label.replace(/\W+/g, '_')}`)}
            >
              {m.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
};

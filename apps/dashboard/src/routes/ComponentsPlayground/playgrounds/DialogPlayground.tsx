import { ReactElement, ReactNode, useState } from 'react';
import { Button } from '@xyne/ui/components/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@xyne/ui/components/dialog';
import { XIcon } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { Canvas, ControlGroup, Note, SelectControl, TextControl, ToggleControl } from '../controls';
import type { PlaygroundProps } from '../registry';
import { Block, Decision, DecisionList, Look, LooksTable, PlaygroundShell } from './shell';
import { TokenUse, TokensTable } from './tokensTable';

/**
 * Dialog playground. Stock @xyne/ui Dialog (Base UI) with a control for every prop that matters:
 * open it for real from the trigger, or read the same content drawn inline in a frame. With
 * "Dashboard usage" on, today's ui/Dialog look (Radix, classes copied) sits beside it and the
 * sections show the plan's four content looks and the nine applied rulings
 * (https://claude.ai/artifact/WxiPPPwBXd2MXjTGmp62Nh). The dashboard wrapper has not landed yet.
 */

const KINDS = ['confirm', 'form', 'picker', 'viewer'] as const;
export type Kind = (typeof KINDS)[number];
const ROLES = ['dialog', 'alertdialog'] as const;
type Role = (typeof ROLES)[number];
const WIDTHS = ['(default: sm:max-w-md, 448px)', 'sm:max-w-sm', 'sm:max-w-3xl'] as const;
type Width = (typeof WIDTHS)[number];
const MODALS = ['true', 'false', 'trap-focus'] as const;
type Modal = (typeof MODALS)[number];

interface Settings {
  kind: Kind;
  title: string;
  description: string;
  role: Role;
  showCloseButton: boolean;
  disablePointerDismissal: boolean;
  modal: Modal;
  width: Width;
  footer: boolean;
  className: string;
}

const DEFAULTS: Settings = {
  kind: 'confirm',
  title: 'Delete this chat?',
  description: 'This removes the chat and its messages for everyone. You can’t undo it.',
  role: 'dialog',
  showCloseButton: true,
  disablePointerDismissal: false,
  modal: 'true',
  width: '(default: sm:max-w-md, 448px)',
  footer: true,
  className: '',
};

const widthClass = (w: Width): string => (w.startsWith('(') ? '' : w);
const modalProp = (m: Modal): boolean | 'trap-focus' =>
  m === 'true' ? true : m === 'false' ? false : m;

const toCode = (s: Settings): string => {
  const root = [
    s.disablePointerDismissal && 'disablePointerDismissal',
    s.modal !== 'true' && (s.modal === 'false' ? 'modal={false}' : "modal='trap-focus'"),
  ].filter(Boolean);
  const content = [
    s.role === 'alertdialog' && "role='alertdialog'",
    !s.showCloseButton && 'showCloseButton={false}',
    cn(widthClass(s.width), s.className) && `className='${cn(widthClass(s.width), s.className)}'`,
  ].filter(Boolean);
  return [
    "import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@xyne/ui/components/dialog';",
    '',
    `<Dialog${root.length ? ' ' + root.join(' ') : ''}>`,
    '  <DialogTrigger>Open</DialogTrigger>',
    `  <DialogContent${content.length ? ' ' + content.join(' ') : ''}>`,
    '    <DialogHeader>',
    `      <DialogTitle>${s.title}</DialogTitle>`,
    s.description ? `      <DialogDescription>${s.description}</DialogDescription>` : '',
    '    </DialogHeader>',
    ...(s.footer ? ['    <DialogFooter>…</DialogFooter>'] : []),
    '  </DialogContent>',
    '</Dialog>',
  ]
    .filter(l => l !== '')
    .join('\n');
};

// ---- Content ------------------------------------------------------------------------------------

const ROWS = ['Design system', 'Growth', 'Support'] as const;

/** The body of each look, shared by the stock dialog, the stock frame and today's frame. */
export const Body = ({ kind }: { kind: Kind }): ReactElement => {
  if (kind === 'form')
    return (
      <input
        defaultValue='Design system'
        aria-label='Name'
        data-track-category='ComponentsPlayground'
        data-track-name='Dialog form input'
        className='h-9 w-full rounded-lg border border-input bg-transparent px-3 text-sm outline-hidden'
      />
    );
  if (kind === 'picker')
    return (
      <ul className='flex flex-col gap-1'>
        {ROWS.map((r, i) => (
          <li
            key={r}
            className={cn(
              'rounded-lg border border-border px-3 py-2 text-sm',
              i === 0 && 'bg-muted',
            )}
          >
            {r}
          </li>
        ))}
      </ul>
    );
  if (kind === 'viewer')
    return (
      <div className='flex h-40 items-center justify-center rounded-lg bg-muted text-xs text-muted-foreground'>
        preview area
      </div>
    );
  return <></>;
};

export const ACTIONS: Record<Kind, readonly [string, string]> = {
  confirm: ['Cancel', 'Delete'],
  form: ['Cancel', 'Save'],
  picker: ['Cancel', 'Choose'],
  viewer: ['Close', 'Download'],
};

export const COPY: Record<Kind, readonly [string, string]> = {
  confirm: [
    'Delete this chat?',
    'This removes the chat and its messages for everyone. You can’t undo it.',
  ],
  form: ['Rename project', 'Pick a name your team will recognise.'],
  picker: ['Choose a project', 'The chat moves there.'],
  viewer: ['Q3 report.pdf', '2.4 MB · uploaded yesterday'],
};

/** Stock Dialog drawn inline: the same classes as the package popup, in a relative frame. */
const StockFrame = ({
  kind,
  className,
  closeButton = true,
}: {
  kind: Kind;
  className?: string;
  closeButton?: boolean;
}): ReactElement => {
  const [title, description] = COPY[kind];
  const [cancel, action] = ACTIONS[kind];
  return (
    <Frame scrim='bg-black/50 backdrop-blur-xs'>
      <div
        className={cn(
          'relative grid w-full max-w-md gap-4 rounded-lg bg-popover p-5 text-sm text-popover-foreground ring-1 ring-foreground/10',
          className,
        )}
      >
        <div className='flex flex-col gap-2'>
          <div className='text-base leading-none font-medium'>{title}</div>
          <div className='text-sm text-muted-foreground'>{description}</div>
        </div>
        <Body kind={kind} />
        <div className='-mx-5 -mb-5 flex justify-end gap-2 rounded-b-lg border-t bg-muted/50 px-5 py-3'>
          <Button variant='outline'>{cancel}</Button>
          <Button variant={kind === 'confirm' ? 'destructive' : 'default'}>{action}</Button>
        </div>
        {closeButton && (
          <span className='absolute top-2 right-2 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground'>
            <XIcon className='size-4' />
          </span>
        )}
      </div>
    </Frame>
  );
};

/** Today's ui/Dialog (Radix): classes copied from components/ui/Dialog/Dialog.tsx and useConfirmDialog. */
export const TodayFrame = ({
  kind,
  className,
}: {
  kind: Kind;
  className?: string;
}): ReactElement => {
  const [title, description] = COPY[kind];
  const [cancel, action] = ACTIONS[kind];
  return (
    <Frame scrim='bg-black/50 backdrop-blur-xs'>
      <div
        className={cn(
          'w-full max-w-md rounded-lg bg-popover text-popover-foreground shadow-lg',
          className,
        )}
      >
        <div className='p-6'>
          <h2 className='mb-2 text-[18px] font-semibold text-foreground'>{title}</h2>
          <p className='mb-6 text-[14px] leading-6 text-muted-foreground'>{description}</p>
          {kind !== 'confirm' && (
            <div className='mb-6'>
              <Body kind={kind} />
            </div>
          )}
          <div className='flex justify-end gap-3'>
            <Button variant='secondary'>{cancel}</Button>
            <Button variant={kind === 'confirm' ? 'destructive' : 'default'}>{action}</Button>
          </div>
        </div>
      </div>
    </Frame>
  );
};

/** A page-sized stand-in for the viewport, so the scrim and the dialog read together. */
export const Frame = ({
  scrim,
  children,
}: {
  scrim: string;
  children: ReactNode;
}): ReactElement => (
  <div className='relative flex w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-background p-4'>
    <div className='pointer-events-none absolute inset-0 flex flex-col gap-2 p-3 text-[10px] text-muted-foreground'>
      <span>Page behind the scrim</span>
      <span className='h-2 w-2/3 rounded bg-muted' />
      <span className='h-2 w-1/2 rounded bg-muted' />
    </div>
    <div className={cn('absolute inset-0', scrim)} />
    <div className='relative flex w-full justify-center py-2'>{children}</div>
  </div>
);

// ---- Tokens -------------------------------------------------------------------------------------

/** Color tokens the stock Dialog reads (packages/xyne-ui/src/components/dialog/index.tsx). */
export const DIALOG_TOKENS: readonly TokenUse[] = [
  { token: 'popover', uses: ['panel fill'] },
  { token: 'popover-foreground', uses: ['panel text'] },
  { token: 'foreground', uses: ['panel edge (ring at 10%)'] },
  { token: 'muted', uses: ['footer band (at 50%)'] },
  { token: 'muted-foreground', uses: ['description text'] },
  { token: 'border', uses: ['footer band top edge'] },
];

// ---- Dashboard usage ----------------------------------------------------------------------------

const looks = (): Look[] =>
  KINDS.map(kind => ({
    id: kind,
    name: { confirm: 'Confirmation', form: 'Form', picker: 'Picker', viewer: 'Viewer' }[kind],
    where: {
      confirm:
        '76 on the shared helpers (23 useConfirmDialog callers, 53 ConfirmDialog uses); 10 delete and purge confirms use the browser box again',
      form: 'forms: create, rename, share, settings (part of the 258 Dialog tags; not split by kind)',
      picker:
        'pickers: choose a channel, project, person, icon (part of the 258 Dialog tags; not split by kind)',
      viewer:
        'viewers: file previews, transcripts, diagrams (some 95vw); the full-screen ones are listed under Full-screen viewers',
    }[kind],
    today: <TodayFrame kind={kind} />,
    planned: <StockFrame kind={kind} />,
    mapping: {
      confirm: "<Dialog> + role='alertdialog' (ConfirmDialog in the dashboard)",
      form: '<Dialog> with the wrapper’s classes',
      picker: '<Dialog> with the wrapper’s classes',
      viewer: '<Dialog> with a wide className (max-w-6xl, 90vw)',
    }[kind],
    ...(kind === 'confirm'
      ? { note: 'Stock draws its own 16px padding and a tinted footer band.' }
      : {}),
  }));

/** The hub's applied rulings (decisions/overlays-O1..O9), chosen option only. */
export const DECISIONS: Decision[] = [
  {
    title: 'O1 · One Dialog for every centred modal — applied',
    detail:
      '258 ui/Dialog tags in 175 files (counted at c16fbd24a0), plus the confirm helpers, use one shell; width and radius go through className.',
    options: [{ label: 'One package Dialog, stock base-nova on Base UI' }],
  },
  {
    title: 'O2 · No AlertDialog — applied',
    detail:
      'Open the confirm look above and switch role to alertdialog; stricter dismissal stays one prop (disablePointerDismissal) away.',
    options: [
      {
        label:
          'Dialog + role=alertdialog on every dashboard confirm; Escape and outside click still close it',
      },
    ],
  },
  {
    title: 'O5 · Close X — applied',
    options: [
      {
        label:
          'Package stays stock (X shown); the dashboard wrapper passes showCloseButton={false}',
      },
    ],
  },
  {
    title: 'O6 · Today’s look lives in the wrapper — applied',
    detail:
      'rounded-lg, no padding, shadow-lg, black/50 blur scrim, max-w-md. Compare the two columns in Dashboard usage.',
    options: [
      {
        label:
          'Package stays as shadcn generates it; the host keeps today’s look through className',
      },
    ],
  },
  {
    title: 'O7 · One ConfirmDialog — applied',
    options: [{ label: 'The six drawings of a confirm become one component on Dialog' }],
  },
  {
    title: 'O8 · Accessible titles — applied',
    options: [{ label: 'Every migrated dialog gets a DialogTitle (visible or sr-only)' }],
  },
  {
    title:
      'ov6 · Viewers and the flow popup on ui/Dialog — ruled 23 Dec, committed 51b5ab4166 and 34f4422d22',
    detail:
      'A viewer opened from the flow popup closed the popup too when the popup was a separate library. Moving the popup (pick B) puts both on one stack.',
    options: [{ label: 'B · move the flow popup onto ui/Dialog (the viewers moved first)' }],
  },
  {
    title: 'ov7 · Dialog look — ruled 23 Dec, 01d80d2a15',
    options: [{ label: 'A · 8px corners, 448px width, 20px padding (package look)' }],
  },
  {
    title: 'ov8 · One shared dimmed backdrop — ruled 23 Dec, 01d80d2a15',
    options: [{ label: 'A · black/50 with the small blur, for dialogs, viewers and phone sheets' }],
  },
  {
    title: 'ov9 · Browser confirm boxes — ruled 27 Dec, 3df96ae672',
    detail:
      'The 10 delete and purge confirms had been moved to the in-app dialog (314b66f153). They are back on window.confirm, same text and logic.',
    options: [
      {
        label: 'B · keep the browser’s own boxes; the in-app confirm stays for the 76 helper sites',
      },
    ],
  },
  {
    title: 'O3, O4, O9 · Scope — applied',
    detail: 'See the Drawer page for O3 and O4.',
    options: [{ label: 'No Sheet; Drawer from Base UI; look-alike panels stay layout' }],
  },
];

// ---- Page ---------------------------------------------------------------------------------------

export const DialogPlayground = ({ compare }: PlaygroundProps): ReactElement => {
  const [s, setS] = useState<Settings>(DEFAULTS);
  const [canvas, setCanvas] = useState<Canvas>('background');
  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void =>
    setS(prev => ({ ...prev, [key]: value }));
  const pickKind = (kind: Kind): void =>
    setS(prev => ({ ...prev, kind, title: COPY[kind][0], description: COPY[kind][1] }));

  const [cancel, action] = ACTIONS[s.kind];
  const cls = cn(widthClass(s.width), s.className);

  const tokens = <TokensTable component='Dialog' tokens={DIALOG_TOKENS} />;
  const notes = (
    <Note>
      Package Dialog (shadcn base-nova on Base UI, Xyne values, O6 A decided 17 Dec): a centred{' '}
      <code>bg-popover</code> panel, 8px corners, 20px padding, a <code>ring-foreground/10</code>{' '}
      edge, an X top right, a tinted footer band (20px sides, 12px top and bottom), the common{' '}
      <code>bg-black/50</code> blurred scrim (O10) and a 448px default width; no size variants. The
      first frame is drawn with these package values; the second is the old Radix look, kept as the
      Before. The dashboard wrapper keeps behaviour only (the phone sheet, backdrop-click and Escape
      handling) plus a temporary <code>p-0 text-base</code> so sites that draw their own padding
      keep today&rsquo;s layout (O7). Open the dialog from the trigger to feel Escape, outside click
      and focus.
    </Note>
  );

  return (
    <PlaygroundShell
      compare={compare}
      canvas={canvas}
      onCanvas={setCanvas}
      preview={
        <div className='flex w-full flex-col items-center gap-4'>
          <Dialog disablePointerDismissal={s.disablePointerDismissal} modal={modalProp(s.modal)}>
            <DialogTrigger
              render={<Button variant='outline' />}
              data-track-category='ComponentsPlayground'
              data-track-name='Open stock Dialog'
            >
              Open dialog
            </DialogTrigger>
            <DialogContent role={s.role} showCloseButton={s.showCloseButton} className={cls}>
              <DialogHeader>
                <DialogTitle>{s.title}</DialogTitle>
                {s.description && <DialogDescription>{s.description}</DialogDescription>}
              </DialogHeader>
              <Body kind={s.kind} />
              {s.footer && (
                <DialogFooter>
                  <DialogClose render={<Button variant='outline' />}>{cancel}</DialogClose>
                  <Button variant={s.kind === 'confirm' ? 'destructive' : 'default'}>
                    {action}
                  </Button>
                </DialogFooter>
              )}
            </DialogContent>
          </Dialog>
          <StockFrame kind={s.kind} className={cls} closeButton={s.showCloseButton} />
        </div>
      }
      code={toCode(s)}
      dashboardLabel='Before · the old ui/Dialog (Radix), classes copied; the wrapper is now on the package Dialog'
      dashboardPreview={<TodayFrame kind={s.kind} />}
      onReset={() => setS(DEFAULTS)}
      settings={
        <>
          <ControlGroup title='Content'>
            <SelectControl label='look' value={s.kind} options={KINDS} onChange={pickKind} />
            <TextControl label='DialogTitle' value={s.title} onChange={v => set('title', v)} />
            <TextControl
              label='DialogDescription'
              value={s.description}
              onChange={v => set('description', v)}
            />
            <ToggleControl
              label='DialogFooter'
              checked={s.footer}
              onChange={v => set('footer', v)}
            />
          </ControlGroup>
          <ControlGroup title='Dialog props'>
            <ToggleControl
              label='disablePointerDismissal'
              checked={s.disablePointerDismissal}
              onChange={v => set('disablePointerDismissal', v)}
              hint='Blocks outside click, as an alert dialog does'
            />
            <SelectControl
              label='modal'
              value={s.modal}
              options={MODALS}
              onChange={v => set('modal', v)}
            />
          </ControlGroup>
          <ControlGroup title='DialogContent props'>
            <SelectControl
              label='role'
              value={s.role}
              options={ROLES}
              onChange={v => set('role', v)}
              hint='alertdialog is what the dashboard ConfirmDialog sets (O2)'
            />
            <ToggleControl
              label='showCloseButton'
              checked={s.showCloseButton}
              onChange={v => set('showCloseButton', v)}
              hint='Stock: on. The dashboard wrapper passes false (O5)'
            />
            <SelectControl
              label='width (className)'
              value={s.width}
              options={WIDTHS}
              onChange={v => set('width', v)}
            />
            <TextControl
              label='className'
              value={s.className}
              onChange={v => set('className', v)}
              mono
              placeholder='rounded-lg'
            />
          </ControlGroup>
        </>
      }
      sections={[
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
      compareSections={[
        {
          id: 'looks',
          label: 'Dashboard usage',
          content: (
            <Block
              title='Today’s looks, from the plan'
              description='The four content looks of the centred dialogs. Today’s column copies main’s classes of ui/Dialog and useConfirmDialog onto plain markup; the stock column draws the package’s classes. The dashboard wrapper has landed: it keeps the sites’ own padding (p-0) on the package popup.'
            >
              <LooksTable looks={looks()} plannedLabel='Stock @xyne/ui Dialog' />
            </Block>
          ),
        },
        { id: 'decisions', label: 'Decisions', content: <DecisionList items={DECISIONS} /> },
        { id: 'tokens', label: 'Color tokens', content: tokens },
        { id: 'notes', label: 'Notes', content: notes },
      ]}
    />
  );
};

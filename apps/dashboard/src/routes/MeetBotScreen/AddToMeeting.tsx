import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { CheckTickSingle, GoogleMeet, PlusDefault } from '@xyne/icons';
import { Loader2 } from 'lucide-react';
import { Button } from '../../components/ui/Button/Button';
import { cn } from '../../utils/classNames';
import { looksLikeMeetingLink } from '../../utils/meetNotetaker';
import { useSendMeetNotetaker } from '../CallHistoryScreen/MeetNotetakerDialog';

/** `meet.google.com/abc-defg-hij?authuser=0` → `abc-defg-hij`. */
const meetCode = (text: string): string | null =>
  /([a-z]{3}-[a-z]{4}-[a-z]{3})/i.exec(text)?.[1]?.toLowerCase() ?? null;

// Only read the clipboard when the browser already allows it — never trigger a permission
// prompt just because the card opened. Unsupported browsers fall through to null.
const readMeetLinkFromClipboard = async (): Promise<string | null> => {
  try {
    const { state } = await navigator.permissions.query({
      name: 'clipboard-read' as PermissionName,
    });
    if (state !== 'granted') return null;
    const text = (await navigator.clipboard.readText()).trim();
    return looksLikeMeetingLink(text) ? text : null;
  } catch {
    return null;
  }
};

/** Sidebar "Add to meeting" button with an inline card that sends the notetaker to a Meet link. */
export function AddToMeeting(): ReactElement {
  const { sending, send } = useSendMeetNotetaker();
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelId = useId();

  const code = looksLikeMeetingLink(link) ? meetCode(link) : null;
  const invalid = link.trim() !== '' && !code;

  useEffect(() => {
    if (!open) return;
    // The list below is animating; preventScroll so focus doesn't also jump the page.
    inputRef.current?.focus({ preventScroll: true });
    void readMeetLinkFromClipboard().then(found => {
      if (!found) return;
      // Never overwrite typed text; select it so typing replaces it.
      setLink(current => current || found);
      requestAnimationFrame(() => inputRef.current?.select());
    });
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      rootRef.current?.querySelector('button')?.focus();
    };
    const onDown = (e: PointerEvent): void => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  const onSubmit = (e: FormEvent): void => {
    e.preventDefault();
    if (!code || sending) return;
    void send(link).then(sent => {
      if (!sent) return;
      setLink('');
      setOpen(false);
    });
  };

  return (
    <div
      ref={rootRef}
      className={cn(
        'transition-[margin] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
        open ? '-mb-5 duration-[250ms]' : 'mb-0 duration-200',
      )}
    >
      <Button
        variant='secondary'
        size='inline'
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={panelId}
        className='w-full gap-3 rounded-[10px] border border-sidebar-border bg-sidebar-accent px-3 py-1.5 tracking-[-0.14px] text-sidebar-accent-foreground hover:bg-sidebar-accent'
        data-track-category='meet-bot'
        data-track-name='add-meet-notetaker'
      >
        <PlusDefault
          aria-hidden='true'
          className={cn(
            'transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
            open && 'rotate-45',
          )}
        />
        <span className='min-w-0 flex-1 truncate text-left'>Add to meeting</span>
      </Button>
      <div
        id={panelId}
        role='group'
        aria-label='Add to meeting'
        {...(!open && { inert: true })}
        className={cn(
          'grid transition-[grid-template-rows] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
          open ? 'grid-rows-[1fr] duration-[250ms]' : 'grid-rows-[0fr] duration-200',
        )}
      >
        {/* Clip widened and padded so the card's shadow isn't cut off. */}
        <div className='-mx-2 overflow-hidden px-2'>
          <form
            onSubmit={onSubmit}
            className={cn(
              'mb-2 mt-2 rounded-xl border border-sidebar-border bg-background p-2 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_4px_12px_-6px_rgba(0,0,0,0.12)]',
              'transition-[opacity,transform] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transform-none',
              open
                ? 'translate-y-0 opacity-100 delay-75 duration-200'
                : '-translate-y-1 opacity-0 duration-100',
            )}
          >
            <div
              className={cn(
                'flex h-9 items-center gap-2.5 rounded-lg border border-transparent bg-muted pl-2.5 pr-2 transition-[border-color,box-shadow] duration-150 focus-within:ring-[3px] focus-within:ring-ring/15',
                invalid && 'border-destructive/50',
              )}
            >
              <GoogleMeet size={16} aria-hidden='true' className='shrink-0' />
              <input
                ref={inputRef}
                value={link}
                onChange={e => setLink(e.target.value)}
                disabled={sending}
                placeholder='Paste a Google Meet link'
                aria-label='Google Meet link'
                aria-invalid={invalid}
                spellCheck={false}
                autoComplete='off'
                className='min-w-0 flex-1 bg-transparent text-sm text-foreground outline-hidden placeholder:text-muted-foreground'
                data-track-category='meet-bot'
                data-track-name='meet-link-input'
              />
              <CheckTickSingle
                size={14}
                aria-hidden='true'
                className={cn(
                  'shrink-0 text-foreground transition-opacity duration-150',
                  code ? 'opacity-100' : 'opacity-0',
                )}
              />
            </div>

            <Button
              type='submit'
              size='sm'
              disabled={!code || sending}
              className='mt-2 h-9 w-full gap-2 rounded-lg active:scale-[0.97] motion-reduce:active:scale-100'
              data-track-category='meet-bot'
              data-track-name='send-meet-notetaker'
            >
              {sending && <Loader2 className='size-3.5 animate-spin' aria-hidden='true' />}
              {sending ? (
                'Sending…'
              ) : code ? (
                <span>
                  Join <span className='font-mono'>{code}</span>
                </span>
              ) : invalid ? (
                'Not a Google Meet link'
              ) : (
                'Join meeting'
              )}
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}

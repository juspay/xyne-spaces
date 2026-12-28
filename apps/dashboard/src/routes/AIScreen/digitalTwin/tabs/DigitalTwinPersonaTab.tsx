import { ReactElement, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  DeleteDustbin01,
  File02Ai,
  PlusDefault,
  SparkleAi01,
  ThreeDotsMenuHorizontal,
} from '@xyne/icons';
import { Button } from '@/components/ui/Button/index';
import { Skeleton } from '@/components/ui/Skeleton';
import { Switch } from '@/components/ui/Switch';
import Textarea from '@/components/ui/Textarea';
import Input from '@/components/ui/Input';
import Tooltip from '@/components/ui/Tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { ClawSealedText } from '@/components/ClawDeviceApproval/ClawDeviceApproval';
import { TabMessage } from '@/routes/AIScreen/library/admin/components/TabMessage';
import { DetailCard } from '@/routes/AIScreen/library/shared/primitives/DetailPrimitives';
import { useAuth } from '@/hooks/useAuth';
import { clawErrorText } from '@/services/claw/clawRequest';
import {
  deleteDigitalTwinMemoryFile,
  listDigitalTwinMemoryFiles,
  saveDigitalTwinMemoryFile,
  setDigitalTwinMemoryFileLoad,
  synthesizeDigitalTwinPersona,
} from '@/services/claw/digitalTwinService';
import { cn } from '@/utils/classNames';

const TRACK_CATEGORY = 'Claw Digital Twin';
// Mirrors the backend's MEMORY_FILE_NAME_RE.
const FILE_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const SYNTH_POLL_MS = 5_000;
const SYNTH_POLL_TICKS = 9;

interface Props {
  /** Lets the page guard tab switches while the editor has unsaved edits. */
  onDirtyChange?: (dirty: boolean) => void;
}

const DigitalTwinPersonaTab = ({ onDirtyChange }: Props): ReactElement => {
  const { user } = useAuth();
  const qc = useQueryClient();
  const key = ['claw-dt-files', user?.id] as const;
  const { data, isLoading, isError, error } = useQuery({
    queryKey: key,
    queryFn: () => listDigitalTwinMemoryFiles(user!.id),
    enabled: !!user?.id,
  });

  const files = data?.files ?? [];
  const maxLoaded = data?.maxLoaded ?? 3;
  const maxChars = data?.maxChars ?? 20_000;
  const loadedCount = files.filter(f => f.loadInPrompt).length;

  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const baseline = useRef('');
  const [switchTo, setSwitchTo] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [newName, setNewName] = useState<string | null>(null);

  const current = files.find(f => f.name === selected) ?? files[0] ?? null;
  const dirty = !!current && draft !== current.content;

  useEffect((): (() => void) => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent): void => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return (): void => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Load the file into the editor; a background rebuild only replaces text the user hasn't touched.
  useEffect((): void => {
    const content = current?.content ?? '';
    const previous = baseline.current;
    setDraft((d): string => (d === previous ? content : d));
    baseline.current = content;
  }, [current?.name, current?.content]);

  const refresh = (): Promise<void> => qc.invalidateQueries({ queryKey: key });

  const save = useMutation({
    mutationFn: ({ name, content }: { name: string; content: string }) =>
      saveDigitalTwinMemoryFile(user!.id, name, content),
    onSuccess: (res, { name }) => {
      void refresh();
      toast.success(res.truncated ? `Saved ${name} (truncated to ${maxChars} chars)` : 'Saved');
    },
    onError: err => toast.error(clawErrorText(err, 'Failed to save file')),
  });

  const toggleLoad = useMutation({
    mutationFn: ({ name, load }: { name: string; load: boolean }) =>
      setDigitalTwinMemoryFileLoad(user!.id, name, load),
    onSuccess: () => void refresh(),
    onError: err => toast.error(clawErrorText(err, 'Could not change load state')),
  });

  const remove = useMutation({
    mutationFn: (name: string) => deleteDigitalTwinMemoryFile(user!.id, name),
    onSuccess: () => {
      setPendingDelete(null);
      setSelected(null);
      void refresh();
      toast.success('File deleted');
    },
    onError: err => toast.error(clawErrorText(err, 'Failed to delete file')),
  });

  const create = useMutation({
    mutationFn: ({ name, content }: { name: string; content: string }) =>
      saveDigitalTwinMemoryFile(user!.id, name, content),
    onSuccess: (_res, { name }) => {
      setNewName(null);
      setSelected(name);
      void refresh();
    },
    onError: err => toast.error(clawErrorText(err, 'Failed to create file')),
  });

  const rebuild = useMutation({
    mutationFn: () => synthesizeDigitalTwinPersona(user!.id),
    onSuccess: () => {
      setConfirmRebuild(false);
      setRebuilding(true);
      toast.success('Rebuilding from your memories — this takes about a minute');
      let ticks = 0;
      const iv = setInterval(() => {
        void refresh();
        if (++ticks >= SYNTH_POLL_TICKS) {
          clearInterval(iv);
          setRebuilding(false);
        }
      }, SYNTH_POLL_MS);
    },
    onError: err => toast.error(clawErrorText(err, 'Could not start rebuild')),
  });

  const select = (name: string): void => {
    if (name === current?.name) return;
    if (dirty) setSwitchTo(name);
    else setSelected(name);
  };

  const submitNew = (): void => {
    const raw = (newName ?? '').trim();
    const name = raw.includes('.') ? raw : `${raw}.md`;
    if (!FILE_NAME_RE.test(name)) {
      toast.error('Use letters, numbers, dot, dash or underscore (max 64 characters)');
      return;
    }
    if (files.some(f => f.name === name)) {
      toast.error(`${name} already exists`);
      return;
    }
    create.mutate({ name, content: '' });
  };

  if (isLoading) {
    return (
      <div className='flex gap-3'>
        <Skeleton className='h-72 w-64 shrink-0 rounded-xl' />
        <Skeleton className='h-72 flex-1 rounded-xl' />
      </div>
    );
  }

  if (isError) {
    return <TabMessage>{clawErrorText(error, 'Could not load persona files.')}</TabMessage>;
  }

  if (files.length === 0) {
    return (
      <div className='flex flex-col items-center gap-3 py-10 text-center'>
        <p className='text-sm text-muted-foreground'>
          Persona files are the notes your Twin always reads, starting with soul.md.
        </p>
        <Button
          type='button'
          size='default'
          loading={create.isPending}
          onClick={() => create.mutate({ name: 'soul.md', content: '# Soul\n' })}
          data-track-category={TRACK_CATEGORY}
          data-track-name='Digital Twin persona: create soul.md'
        >
          Create soul.md
        </Button>
      </div>
    );
  }

  const over = draft.length > maxChars;

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <p className='text-sm text-muted-foreground'>
          Files your Twin always reads. Load up to {maxLoaded} into its prompt.
        </p>
        <div className='flex items-center gap-2'>
          <span className='text-xs tabular-nums text-muted-foreground'>
            Loaded {loadedCount}/{maxLoaded}
          </span>
          <Button
            type='button'
            variant='outline'
            size='default'
            loading={rebuilding}
            onClick={() => setConfirmRebuild(true)}
            data-track-category={TRACK_CATEGORY}
            data-track-name='Digital Twin persona: rebuild from memories'
          >
            <SparkleAi01 className='size-4' aria-hidden />
            {rebuilding ? 'Rebuilding…' : 'Rebuild from memories'}
          </Button>
        </div>
      </div>

      <div className='flex flex-col gap-3 md:flex-row'>
        <div className='rounded-2xl border border-border bg-card md:w-64 md:shrink-0'>
          <ul className='flex flex-col'>
            {files.map(f => {
              const atCap = !f.loadInPrompt && loadedCount >= maxLoaded;
              return (
                <li
                  key={f.name}
                  className={cn(
                    'flex items-center gap-2 border-b border-border px-3 py-2 last:border-b-0',
                    f.name === current?.name && 'bg-muted',
                  )}
                >
                  <button
                    type='button'
                    onClick={() => select(f.name)}
                    data-track-category={TRACK_CATEGORY}
                    data-track-name='Digital Twin persona: select file'
                    className='flex min-w-0 flex-1 items-center gap-2 text-left'
                  >
                    <File02Ai className='size-4 shrink-0 text-muted-foreground' aria-hidden />
                    <span className='truncate text-sm text-foreground'>{f.name}</span>
                  </button>
                  <Tooltip
                    side='top'
                    content={
                      atCap
                        ? `Only ${maxLoaded} files can load at once. Turn one off first.`
                        : f.loadInPrompt
                          ? 'Loaded into your Twin’s prompt'
                          : 'Load into your Twin’s prompt'
                    }
                  >
                    <span className='flex'>
                      <Switch
                        checked={f.loadInPrompt}
                        disabled={atCap || toggleLoad.isPending}
                        onCheckedChange={load => toggleLoad.mutate({ name: f.name, load })}
                        aria-label={`Load ${f.name} into prompt`}
                        data-track-category={TRACK_CATEGORY}
                        data-track-name='Digital Twin persona: toggle load'
                      />
                    </span>
                  </Tooltip>
                </li>
              );
            })}
          </ul>
          <div className='border-t border-border p-2'>
            {newName === null ? (
              <Button
                type='button'
                variant='ghost'
                size='default'
                onClick={() => setNewName('')}
                data-track-category={TRACK_CATEGORY}
                data-track-name='Digital Twin persona: new file'
                className='w-full justify-start text-muted-foreground'
              >
                <PlusDefault className='size-4' aria-hidden />
                New file
              </Button>
            ) : (
              <form
                onSubmit={e => {
                  e.preventDefault();
                  submitNew();
                }}
                className='flex items-center gap-1.5'
              >
                <Input
                  autoFocus
                  value={newName}
                  onChange={e => setNewName(e.target.value)}
                  placeholder='notes.md'
                  aria-label='New file name'
                />
                <Button
                  type='submit'
                  size='default'
                  loading={create.isPending}
                  data-track-category={TRACK_CATEGORY}
                  data-track-name='Digital Twin persona: create file'
                >
                  Add
                </Button>
              </form>
            )}
          </div>
        </div>

        {current && (
          <DetailCard className='flex min-w-0 flex-1 flex-col'>
            <div className='flex items-center gap-2 border-b border-border px-4 py-2'>
              <span className='truncate text-sm font-medium text-foreground'>{current.name}</span>
              <span
                className={cn(
                  'ml-auto text-xs tabular-nums',
                  over ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {draft.length.toLocaleString()} / {maxChars.toLocaleString()}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon'
                    aria-label='File actions'
                    data-track-category={TRACK_CATEGORY}
                    data-track-name='Digital Twin persona: file menu'
                    className='text-muted-foreground'
                  >
                    <ThreeDotsMenuHorizontal className='size-4' aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align='end'>
                  <DropdownMenuItem
                    onSelect={() => setPendingDelete(current.name)}
                    className='text-destructive'
                  >
                    <DeleteDustbin01 className='mr-2 size-4' aria-hidden />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            {/* No editor for a file this browser couldn't open: Save stays off, as nothing changes. */}
            <ClawSealedText value={current.content} className='min-h-72 flex-1 p-4'>
              <Textarea
                value={draft}
                onChange={e => setDraft(e.target.value)}
                spellCheck={false}
                placeholder='Write this persona file in markdown…'
                aria-label={`Edit ${current.name}`}
                data-track-category={TRACK_CATEGORY}
                data-track-name='Digital Twin persona: edit file'
                className='min-h-72 flex-1 rounded-none border-0 font-mono'
              />
            </ClawSealedText>
            <div className='flex items-center justify-end gap-2 border-t border-border px-4 py-2'>
              {over && (
                <span className='mr-auto text-xs text-destructive'>
                  Over the limit — the end will be cut off when saved.
                </span>
              )}
              <Button
                type='button'
                variant='outline'
                size='default'
                disabled={!dirty}
                onClick={() => setDraft(current.content)}
                data-track-category={TRACK_CATEGORY}
                data-track-name='Digital Twin persona: discard'
              >
                Discard
              </Button>
              <Button
                type='button'
                size='default'
                disabled={!dirty}
                loading={save.isPending}
                onClick={() => save.mutate({ name: current.name, content: draft })}
                data-track-category={TRACK_CATEGORY}
                data-track-name='Digital Twin persona: save'
              >
                Save
              </Button>
            </div>
          </DetailCard>
        )}
      </div>

      <ConfirmDialog
        open={switchTo !== null}
        onOpenChange={open => !open && setSwitchTo(null)}
        title='Discard unsaved changes?'
        description={`Your edits to ${current?.name} will be lost.`}
        confirmLabel='Discard'
        danger
        trackCategory={TRACK_CATEGORY}
        onConfirm={() => {
          setDraft(baseline.current);
          setSelected(switchTo);
          setSwitchTo(null);
        }}
      />
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={open => !open && setPendingDelete(null)}
        title={`Delete ${pendingDelete}?`}
        description='This can’t be undone.'
        confirmLabel='Delete'
        danger
        loading={remove.isPending}
        trackCategory={TRACK_CATEGORY}
        onConfirm={() => pendingDelete && remove.mutate(pendingDelete)}
      />
      <ConfirmDialog
        open={confirmRebuild}
        onOpenChange={setConfirmRebuild}
        title='Rebuild persona from memories?'
        description='Your Twin rewrites its persona files from the memories you approved. The new text is applied directly and replaces the current files, with no preview. Save anything you want to keep elsewhere first.'
        confirmLabel='Rebuild'
        loading={rebuild.isPending}
        trackCategory={TRACK_CATEGORY}
        onConfirm={() => rebuild.mutate()}
      />
    </div>
  );
};

export default DigitalTwinPersonaTab;

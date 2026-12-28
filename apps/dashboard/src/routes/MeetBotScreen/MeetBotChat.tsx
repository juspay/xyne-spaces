import { useRef, useState, type ChangeEvent, type ComponentType, type ReactElement } from 'react';
import { toast } from 'sonner';
import {
  ArrowRight,
  BalanceScaleLaw,
  ClipboardCheck,
  Notebook,
  ReminderAnticlockwise,
  type PikaIconProps,
} from '@xyne/icons';
import { AIEmptyState } from '../../components/AIScreen/AIEmptyState';
import { Button } from '../../components/ui/Button/Button';
import type { ContextSelections } from '../../components/Chat/XyneAISidebar/components/ContextPickerPanel';
import { Composer } from '../../components/Composer/Composer';
import type {
  ComposerHandle,
  ContextRef,
  KnowledgeSelection,
  PickedContext,
} from '../../components/Composer/Composer.types';
import { addPicked, pickedRefsOf, removePicked } from '../../components/Composer/Composer.utils';
import { knowledgeTrayItems, selectionTrayItems } from '../../components/Composer/ComposerControls';
import { cn } from '../../utils/classNames';
import AIScreen from '../AIScreen/AIScreen';

const ENTER =
  'animate-in fade-in-0 slide-in-from-bottom-1 duration-200 motion-reduce:slide-in-from-bottom-0 ease-[cubic-bezier(0.23,1,0.32,1)]';

/** Example questions by topic; each is sent to Ask AI as typed. */
const TOPICS = [
  { label: 'Catch up', questions: ["Summarise yesterday's calls", 'What changed this week?'] },
  { label: 'Action items', questions: ['What do I owe this week?', 'What is overdue?'] },
  { label: 'Decisions', questions: ['What did we decide this week?', 'What is still undecided?'] },
  {
    label: 'Meeting prep',
    questions: ['Prep me for my next call', 'Draft an agenda for my next call'],
  },
];

// Indexed in TOPICS order; status tokens so light and dark mode come for free.
const TOPIC_STYLE: {
  icon: ComponentType<PikaIconProps>;
  text: string;
  fill: string;
  ring: string;
}[] = [
  {
    icon: ReminderAnticlockwise,
    text: 'text-status-scheduled',
    fill: 'bg-status-scheduled/8 hover:bg-status-scheduled/14',
    ring: 'shadow-status-scheduled/35',
  },
  {
    icon: ClipboardCheck,
    text: 'text-status-pending',
    fill: 'bg-status-pending/10 hover:bg-status-pending/16',
    ring: 'shadow-status-pending/40',
  },
  {
    icon: BalanceScaleLaw,
    text: 'text-status-paused',
    fill: 'bg-status-paused/8 hover:bg-status-paused/14',
    ring: 'shadow-status-paused/35',
  },
  {
    icon: Notebook,
    text: 'text-status-success',
    fill: 'bg-status-success/8 hover:bg-status-success/14',
    ring: 'shadow-status-success/35',
  },
];

function Topics({ onAsk }: { onAsk: (question: string) => void }): ReactElement {
  const [open, setOpen] = useState<number | null>(null);
  const topic = open === null ? undefined : TOPICS[open];
  const style = open === null ? undefined : TOPIC_STYLE[open];

  return (
    <div className='mt-4'>
      <ul className='flex flex-wrap gap-1.5'>
        {TOPICS.map(({ label }, i) => {
          const { icon: Icon, text, fill, ring } = TOPIC_STYLE[i]!;
          const selected = open === i;
          return (
            <li key={label}>
              <Button
                variant='ghost'
                size='inline'
                aria-expanded={selected}
                aria-controls='meet-bot-topic-questions'
                onClick={() => setOpen(selected ? null : i)}
                className={cn(
                  'h-8 gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-[background-color,border-color,color,box-shadow,transform] duration-150 active:scale-[0.97] motion-reduce:active:scale-100',
                  selected
                    ? cn('border-transparent text-foreground shadow-[0_0_0_1.5px]', fill, ring)
                    : 'border-border text-muted-foreground hover:bg-transparent [@media(hover:hover)]:hover:border-foreground/25 [@media(hover:hover)]:hover:text-foreground',
                )}
                data-track-category='meet-bot'
                data-track-name='chat-topic'
              >
                <Icon
                  size={14}
                  aria-hidden='true'
                  variant={selected ? 'Solid' : 'Stroke'}
                  className={text}
                />
                {label}
              </Button>
            </li>
          );
        })}
      </ul>

      {/* Reserves room for two questions so opening a topic doesn't shift the layout. */}
      <div id='meet-bot-topic-questions' className='mt-2 min-h-[72px]'>
        {topic && style && (
          <ul key={topic.label} className='-mx-2.5'>
            {topic.questions.map((question, i) => (
              <li
                key={question}
                className={ENTER}
                style={{ animationDelay: `${i * 35}ms`, animationFillMode: 'both' }}
              >
                <Button
                  variant='ghost'
                  size='inline'
                  onClick={() => onAsk(question)}
                  className='group h-9 w-full gap-2.5 rounded-lg px-2.5 text-left font-normal text-muted-foreground hover:bg-muted hover:text-foreground'
                  data-track-category='meet-bot'
                  data-track-name='chat-suggestion'
                >
                  <style.icon size={14} aria-hidden='true' className={cn('shrink-0', style.text)} />
                  <span className='min-w-0 flex-1 truncate text-sm'>{question}</span>
                  <ArrowRight
                    size={14}
                    aria-hidden='true'
                    className={cn(
                      'shrink-0 opacity-0 transition-[opacity,transform] duration-150 group-focus-visible:opacity-100 [@media(hover:hover)]:-translate-x-1 [@media(hover:hover)]:group-hover:translate-x-0 [@media(hover:hover)]:group-hover:opacity-100',
                      style.text,
                    )}
                  />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const NO_SELECTIONS: ContextSelections = {
  channels: [],
  tickets: [],
  canvases: [],
  transcripts: [],
  recordings: [],
  localFolders: [],
};
const NO_KNOWLEDGE: KnowledgeSelection = { collections: [], folders: [], files: [] };

/** The Xyne AI composer without agent/model pickers, slash commands or voice mode. */
export function MeetBotComposer({
  onSend,
  placeholder,
  anchor,
}: {
  onSend: (text: string) => void;
  placeholder: string;
  anchor: 'top' | 'bottom';
}): ReactElement {
  const composerRef = useRef<ComposerHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [selections, setSelections] = useState(NO_SELECTIONS);
  // Picks can arrive back to back before a render; the ref is always current.
  const selectionsRef = useRef(selections);
  const [knowledge, setKnowledge] = useState(NO_KNOWLEDGE);
  const [files, setFiles] = useState<File[]>([]);

  const setPicked = (next: ContextSelections): void => {
    selectionsRef.current = next;
    setSelections(next);
  };
  const kbCount = knowledge.collections.length + knowledge.folders.length + knowledge.files.length;
  const onPick = (item: PickedContext): boolean => {
    const result = addPicked(selectionsRef.current, item, kbCount);
    if ('error' in result) {
      toast.error(result.error, { duration: 2500 });
      return false;
    }
    setPicked(result.next);
    return true;
  };
  const onUnpick = (ref: ContextRef): void => setPicked(removePicked(selectionsRef.current, ref));

  const addFiles = (added: File[]): void => setFiles(prev => [...prev, ...added]);
  const onFileInput = (e: ChangeEvent<HTMLInputElement>): void => {
    addFiles(Array.from(e.target.files ?? []));
    e.target.value = '';
  };

  const submit = (): void => {
    const text = value.trim();
    if (!text) return;
    onSend(text);
    composerRef.current?.clear();
    setValue('');
    setPicked(NO_SELECTIONS);
    setKnowledge(NO_KNOWLEDGE);
    setFiles([]);
  };

  const without = (key: keyof KnowledgeSelection, id: string): void =>
    setKnowledge(k => ({ ...k, [key]: k[key].filter(scope => scope.id !== id) }));

  return (
    <>
      <input
        ref={fileInputRef}
        type='file'
        multiple
        onChange={onFileInput}
        className='hidden'
        aria-label='Upload files'
        data-track-category='meet-bot'
        data-track-name='chat-attach-files'
      />
      <Composer
        ref={composerRef}
        value={value}
        onValueChange={setValue}
        placeholder={placeholder}
        autoFocus
        isStreaming={false}
        anchor={anchor}
        onSubmit={submit}
        onStop={() => undefined}
        trayItems={[
          ...selectionTrayItems(selections, onUnpick),
          ...knowledgeTrayItems(knowledge.collections, knowledge.folders, knowledge.files, {
            collection: id => without('collections', id),
            folder: id => without('folders', id),
            file: id => without('files', id),
          }),
        ]}
        attachments={files.map((file, i) => ({
          key: `${i}-${file.name}`,
          file,
          onRemove: (): void => setFiles(prev => prev.filter(f => f !== file)),
        }))}
        pickedRefs={pickedRefsOf(selections)}
        onPick={onPick}
        onUnpick={onUnpick}
        commands={[]}
        plus={{
          onAttachFiles: () => fileInputRef.current?.click(),
          knowledge: { agent: null, ...knowledge, onChange: setKnowledge },
          createCanvasEnabled: false,
          webSearchEnabled: false,
          webSearchAccessible: false,
          deepResearchEnabled: false,
          deepResearchAccessible: false,
        }}
        agent={null}
        model={null}
        onFilesPasted={addFiles}
      />
    </>
  );
}

export function MeetBotAIChat(): ReactElement {
  return (
    <AIScreen
      basePath='meet-bot'
      sidebar={null}
      emptyState={send => <MeetBotLanding onSend={send} />}
    />
  );
}

function MeetBotLanding({ onSend }: { onSend: (text: string) => void }): ReactElement {
  return (
    <>
      <AIEmptyState className='text-left! text-[30px]!' />
      <div className='mt-6'>
        <MeetBotComposer
          onSend={onSend}
          placeholder='Ask about a call, a decision, or what you owe'
          anchor='top'
        />
      </div>
      <Topics onAsk={onSend} />
    </>
  );
}

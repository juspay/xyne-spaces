import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Editor } from '@tiptap/react';
import { cn } from '../../utils/classNames';
import useMeasure from '../../hooks/useMeasure';
import { posthogService } from '../../services/Analytics/posthogService';
import { MediaViewer } from '../ui/files';
import { VoiceInput, type VoiceInputHandle } from '../ui/InputBox/VoiceInput';
import { PLACEHOLDERS } from '../Composer/Composer';
import type {
  ActiveTrigger,
  ComposerHandle,
  ComposerProps,
  ThinkingLevel,
} from '../Composer/Composer.types';
import { cleanEditorText, refKey } from '../Composer/Composer.utils';
import { CollectionsSubmenu } from '../Composer/ComposerCollections';
import { AgentsSubmenu, ModeChips, PlusMenu } from '../Composer/ComposerControls';
import { ComposerAgentLip, useAgentTint } from '../Composer/ComposerAgentLip';
import { ComposerGlow } from '../Composer/ComposerGlow';
import {
  ComposerAttachButton,
  ComposerAttachments,
  ComposerContextPill,
  ComposerEditor,
  ComposerMicButton,
  ComposerModelPicker,
  ComposerPillRow,
  ComposerSendButton,
  ComposerShell,
  openComposerTrigger,
  useContextMentions,
  useSlashCommands,
  type ModelChoice,
} from '../UnifiedComposer';
import { ListeningBars } from '../Composer/ListeningBars';
import { useCarryOver } from '../UnifiedComposer/useCarryOver';
import { ComposerQueuedMessage } from '../UnifiedComposer/ComposerQueuedMessage';
import type { ProjectFolder } from '../Composer/useProjectFiles';
import { ComposerPlanReady } from '../UnifiedComposer/ComposerPlanMode';

/** Below this width the toolbar's mode chips drop their labels. */
const COMPACT_WIDTH = 520;

/** Plain text → paragraphs, for text the host sets (a prompt, a cleared box). */
const textToDoc = (text: string): { type: 'doc'; content: object[] } => ({
  type: 'doc',
  content: text.split('\n').map(line => ({
    type: 'paragraph',
    ...(line ? { content: [{ type: 'text', text: line }] } : {}),
  })),
});

const editorText = (editor: Editor): string =>
  cleanEditorText(editor.getText({ blockSeparator: '\n' }));

export interface AIComposerBoxProps extends ComposerProps {
  /** The agent whose models the model control lists ("ask-ai" when none is picked). */
  modelAgentSlug: string;
  below?: ReactNode;
  localOnlyReason?: string | null;
  footerExtra?: ReactNode;
  queued?: {
    text: string;
    attachmentCount: number;
    onSendNow: () => void;
    onRemove: () => void;
  } | null;
  projectFolder?: ProjectFolder | null;
  plan?: {
    onToggle: () => void;
    ready: { onBuild: () => void; onDismiss: () => void } | null;
  } | null;
}

/**
 * The AI page's composer on the unified shell. It takes what the shared `Composer`
 * takes (the host still owns the text, context, attachments, agent and model) and draws
 * it with the new parts: "/", "@" and "#" open in the lip, context and files are pills
 * in one row above the text, and the footer holds "+", the agent, the search modes, the
 * model (with effort and Fast inside), dictation, and voice mode ↔ send ↔ stop.
 */
export const AIComposerBox = forwardRef<ComposerHandle, AIComposerBoxProps>(
  function AIComposerBox(props, ref) {
    const {
      value,
      autoFocus,
      isStreaming,
      onStop,
      sendTrackingMetadata,
      trayItems,
      attachments = [],
      pickedRefs,
      onPick,
      onUnpick,
      commands,
      plus,
      agent,
      model,
      fast,
      lastUserMessage,
      onEnterVoiceMode,
      hideToolbar = false,
      children,
      className,
      modelAgentSlug,
      below,
      localOnlyReason = null,
      footerExtra,
      queued = null,
      projectFolder = null,
      plan = null,
    } = props;

    const [defaultPlaceholder] = useState(
      () => PLACEHOLDERS[Math.floor(Math.random() * PLACEHOLDERS.length)] ?? PLACEHOLDERS[0]!,
    );
    const placeholder = isStreaming
      ? 'Type a follow-up. It sends when this reply finishes'
      : (props.placeholder ?? defaultPlaceholder);

    // Editor callbacks are bound once, so they read props through a ref.
    const latest = useRef(props);
    latest.current = props;

    const editorRef = useRef<Editor | null>(null);
    const [editor, setEditor] = useState<Editor | null>(null);
    const [isEmpty, setIsEmpty] = useState(value.trim() === '');
    // What the editor last reported; a `value` that differs was set by the host.
    const lastEmittedRef = useRef('');
    const [previewing, setPreviewing] = useState<File | null>(null);
    const voiceRef = useRef<VoiceInputHandle>(null);
    const [voice, setVoice] = useState({ isRecording: false, isTranscribing: false });

    const slash = useSlashCommands(commands);
    const mentions = useContextMentions({ pickedRefs, onPick, onUnpick, projectFolder });
    const { quietly, removeMentions, userTags, mentioned } = mentions;
    const slashOpenRef = useRef(false);
    slashOpenRef.current = slash.menu !== null;
    const mentionsOpenRef = useRef(false);
    mentionsOpenRef.current = mentions.open;

    useEffect(() => {
      latest.current.onUserTagsChange?.(userTags);
    }, [userTags]);

    // Text the host sets (send clears it, a suggestion fills it) replaces the document,
    // without reading as the user deleting their mentions.
    useEffect(() => {
      if (!editor || value === lastEmittedRef.current) return;
      lastEmittedRef.current = value;
      quietly(() => editor.commands.setContent(textToDoc(value), { emitUpdate: false }));
      setIsEmpty(value.trim() === '');
    }, [editor, value, quietly]);

    useEffect(() => {
      if (!editor || !autoFocus) return undefined;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
        return undefined;
      }
      const frame = requestAnimationFrame(() => editor.commands.focus('end'));
      return (): void => cancelAnimationFrame(frame);
    }, [editor, autoFocus]);

    const submit = useCallback((trigger: 'button' | 'enter'): void => {
      const current = editorRef.current;
      const text = current ? editorText(current).trim() : '';
      if (!text) return;
      voiceRef.current?.abortForSend();
      latest.current.onSubmit(trigger);
    }, []);

    const focusEditor = useCallback((): void => {
      editorRef.current?.commands.focus();
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        focus: (): void => {
          editorRef.current?.commands.focus('end');
        },
        clear: (): void => {
          const current = editorRef.current;
          lastEmittedRef.current = '';
          if (current) {
            quietly(() => current.commands.setContent(textToDoc(''), { emitUpdate: false }));
          }
          setIsEmpty(true);
        },
        setText: (text: string): void => {
          const current = editorRef.current;
          if (!current) return;
          quietly(() => current.commands.setContent(textToDoc(text)));
          current.commands.focus('end');
        },
        insertText: (text: string): void => {
          editorRef.current?.chain().focus().insertContent(text).run();
        },
        openTrigger: (char: '@' | '/'): void => {
          if (editorRef.current) openComposerTrigger(editorRef.current, char);
        },
        isMenuOpen: (): boolean => slashOpenRef.current || mentionsOpenRef.current,
        abortDictation: (): void => voiceRef.current?.abortForSend(),
      }),
      [quietly],
    );

    const editorProps = {
      triggers: ['/', '@', '#'] as const,
      onReady: (created: Editor): void => {
        editorRef.current = created;
        setEditor(created);
        slash.editorProps.onReady(created);
        mentions.editorProps.onReady(created);
      },
      onTriggerChange: (trigger: ActiveTrigger | null): void => {
        slash.editorProps.onTriggerChange(trigger);
        mentions.editorProps.onTriggerChange(trigger);
      },
      onDocChange: (changed: Editor): void => {
        const text = editorText(changed);
        lastEmittedRef.current = text;
        setIsEmpty(text.trim() === '');
        mentions.editorProps.onDocChange(changed);
        latest.current.onValueChange(text);
      },
      onKeyDown: (event: KeyboardEvent): boolean => {
        // An open "/", "@" or "#" list takes its keys first; then Enter sends.
        if (slash.editorProps.onKeyDown(event)) return true;
        if (mentions.editorProps.onKeyDown(event)) return true;
        const planControl = latest.current.plan;
        if (event.key === 'Tab' && event.shiftKey && planControl) {
          event.preventDefault();
          planControl.onToggle();
          return true;
        }
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          // Keyboard submit is invisible to autocapture; emit it explicitly.
          posthogService.capture('ai_query_submit', { trigger: 'keyboard', keyCombo: 'enter' });
          submit('enter');
          return true;
        }
        return false;
      },
    };

    const rootRef = useRef<HTMLDivElement>(null);
    const { width } = useMeasure({ ref: rootRef, observeResize: true });
    const compact = width > 0 && width < COMPACT_WIDTH;

    // What is mentioned in the text already shows there; a pill is for the rest (a mode
    // the message runs in, context that came with the chat, a knowledge scope).
    const pills = trayItems.filter(item => !(item.ref && mentioned.has(refKey(item.ref))));
    const hasPills = pills.length > 0 || attachments.length > 0;
    const modelChoice: ModelChoice = {
      model: model?.selectedModel ?? null,
      thinkingLevel: model?.thinkingLevel ?? null,
      fast: fast?.enabled ?? false,
    };
    const changeModel = (next: ModelChoice): void => {
      if (!model) return;
      if (next.model !== modelChoice.model) model.onSelectModel(next.model);
      if (next.thinkingLevel !== modelChoice.thinkingLevel) {
        model.onSelectThinking(next.thinkingLevel satisfies ThinkingLevel | null);
      }
      if (fast && next.fast !== modelChoice.fast) fast.onToggle();
    };

    const menuOpen = slash.menu !== null || mentions.open;
    const tint = useCarryOver('agent-lip-tint', useAgentTint(agent));
    const agentLip =
      agent && !hideToolbar ? <ComposerAgentLip agent={agent} returnFocus={focusEditor} /> : null;
    const queuedRow = queued ? (
      <ComposerQueuedMessage
        text={queued.text}
        attachmentCount={queued.attachmentCount}
        onSendNow={queued.onSendNow}
        onRemove={queued.onRemove}
      />
    ) : null;
    const planRow = plan?.ready ? (
      <ComposerPlanReady onBuild={plan.ready.onBuild} onDismiss={plan.ready.onDismiss} />
    ) : null;
    const restingLip = queuedRow || planRow || agentLip;

    return (
      <div ref={rootRef} className={cn('relative w-full', className)} data-testid='composer'>
        <ComposerGlow active={voice.isRecording}>
          <ComposerShell
            lipTone={menuOpen || !restingLip ? 'surface' : 'muted'}
            lipFlush={!menuOpen && Boolean(restingLip)}
            tint={tint}
            // The "@" picker stays mounted once opened (its search survives), so the lip
            // closes around it instead of unmounting it.
            lip={
              restingLip || slash.menu || mentions.menu ? (
                <>
                  {!menuOpen && queuedRow}
                  {!menuOpen && planRow}
                  {!menuOpen && agentLip}
                  {slash.menu}
                  {mentions.menu}
                </>
              ) : null
            }
            lipOpen={menuOpen || Boolean(restingLip)}
            below={hideToolbar ? undefined : below}
            header={
              hasPills ? (
                <ComposerPillRow label='Context and attachments'>
                  {pills.map(item => {
                    const remove = item.onRemove;
                    const pillRef = item.ref;
                    return (
                      <ComposerContextPill
                        key={item.key}
                        icon={item.icon}
                        label={item.label}
                        title={item.title}
                        accent={item.tone === 'accent'}
                        onClick={item.onClick}
                        onRemove={
                          remove
                            ? (): void => {
                                // A pill removed here takes its inline mentions with it.
                                if (pillRef) removeMentions(pillRef);
                                remove();
                              }
                            : undefined
                        }
                      />
                    );
                  })}
                  <ComposerAttachments
                    bare
                    items={attachments.map(a => ({ id: a.key, file: a.file }))}
                    onRemove={id => attachments.find(a => a.key === id)?.onRemove()}
                    onPreview={setPreviewing}
                  />
                </ComposerPillRow>
              ) : null
            }
            footerStart={
              hideToolbar ? undefined : (
                <>
                  <PlusMenu
                    trigger={<ComposerAttachButton />}
                    plus={plus}
                    collections={<CollectionsSubmenu knowledge={plus.knowledge} />}
                    agents={agent ? <AgentsSubmenu agent={agent} /> : null}
                    onTrigger={char => {
                      if (editorRef.current) openComposerTrigger(editorRef.current, char);
                    }}
                    returnFocus={focusEditor}
                  />
                  {footerExtra}
                  <ModeChips plus={plus} compact={compact} />
                </>
              )
            }
            footerEnd={
              hideToolbar ? undefined : (
                <>
                  {model && (
                    <ComposerModelPicker
                      agentSlug={modelAgentSlug}
                      value={modelChoice}
                      onChange={changeModel}
                      disabled={model.disabled ?? false}
                      // An instant agent always runs instant, so speed isn't a choice.
                      showFast={Boolean(fast)}
                      provider={model.provider ?? null}
                      localOnlyReason={localOnlyReason}
                    />
                  )}
                  <ComposerMicButton
                    recording={voice.isRecording}
                    transcribing={voice.isTranscribing}
                    disabled={isStreaming}
                    onClick={() => voiceRef.current?.toggle()}
                  />
                  <ComposerSendButton
                    hasContent={!isEmpty}
                    onClick={() => submit('button')}
                    streaming={isStreaming}
                    onStop={onStop}
                    {...(onEnterVoiceMode ? { onVoiceMode: onEnterVoiceMode } : {})}
                    /* eslint-disable @typescript-eslint/naming-convention -- DOM attribute names */
                    sendAttrs={{
                      'data-ph-capture-attribute-track-id': 'ai_composer_send',
                      'data-track-category': 'XyneAI',
                      'data-track-name': 'SEND_MESSAGE',
                      'data-track-metadata': sendTrackingMetadata,
                      'data-testid': 'composer-send',
                    }}
                    stopAttrs={{
                      'data-ph-capture-attribute-track-id': 'abort_message',
                      'data-track-category': 'XyneAI',
                      'data-track-name': 'STOP_GENERATION',
                      'data-testid': 'composer-send',
                    }}
                    /* eslint-enable @typescript-eslint/naming-convention */
                  />
                </>
              )
            }
          >
            <div className='relative'>
              <ComposerEditor
                placeholder={placeholder}
                ariaLabel='Message'
                plainBlocks
                onFilesPasted={files => latest.current.onFilesPasted(files)}
                {...(lastUserMessage ? { lastUserMessage } : {})}
                className={cn(voice.isRecording && isEmpty && 'invisible')}
                {...editorProps}
              />
              {voice.isRecording && isEmpty && (
                <div className='pointer-events-none absolute inset-x-0 top-0 flex h-6 select-none items-center gap-3'>
                  <ListeningBars />
                </div>
              )}
            </div>
          </ComposerShell>
        </ComposerGlow>

        {previewing && <MediaViewer file={previewing} isOpen onClose={() => setPreviewing(null)} />}
        {/* Host popovers hang from the composer's top edge. */}
        {children && <div className='absolute inset-x-0 top-0 z-40'>{children}</div>}
        <VoiceInput
          ref={voiceRef}
          editor={editor}
          headless
          disabled={isStreaming}
          onStateChange={setVoice}
        />
      </div>
    );
  },
);

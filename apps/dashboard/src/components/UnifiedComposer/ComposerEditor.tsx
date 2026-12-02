import { useEffect, useRef, type ReactElement } from 'react';
import { useEditor, EditorContent, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import LinkExtension from '@tiptap/extension-link';
import { cn } from '@/utils/classNames';
import { LinkSyncPlugin } from '../ui/TipTapExtensions/LinkSyncPlugin';
import {
  ATOM_PLACEHOLDER,
  composerKeyAction,
  findTrigger,
  largePasteFile,
} from '../Composer/Composer.utils';
import type { ActiveTrigger, TriggerChar } from '../Composer/Composer.types';
import { ContextMention, VoiceShimmerMark } from '../Composer/ComposerEditor';
import { SlashCommandNode } from './SlashCommandNode';

export interface ComposerEditorProps {
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  onReady?: (editor: Editor) => void;
  /** Fires on every change with whether the draft is empty. */
  onEmptyChange?: (isEmpty: boolean) => void;
  /** Characters that open a menu while typing (same rule as the AI composer). */
  triggers?: readonly TriggerChar[];
  /** The trigger the caret is in, or null once it leaves it. */
  onTriggerChange?: (trigger: ActiveTrigger | null) => void;
  /** Sees every key first; return true to stop the editor handling it. */
  onKeyDown?: (event: KeyboardEvent) => boolean;
  /** Fires after every change to the document. */
  onDocChange?: (editor: Editor) => void;
  /** Pasted files, and text too long for the message (as a .txt or .json file). */
  onFilesPasted?: (files: File[]) => void;
  /** ↑ in an empty box brings this back to edit. */
  lastUserMessage?: string;
  /** The text box's accessible name; the placeholder when not given. */
  ariaLabel?: string;
  /**
   * For text sent as plain text (an AI prompt): typing "# " or "---" stays as typed
   * instead of becoming a heading or a rule, whose marker the plain text would lose.
   */
  plainBlocks?: boolean;
}

/** Plain text → paragraphs. */
const textToDoc = (text: string): { type: 'doc'; content: object[] } => ({
  type: 'doc',
  content: text.split('\n').map(line => ({
    type: 'paragraph',
    ...(line ? { content: [{ type: 'text', text: line }] } : {}),
  })),
});

/** The trigger right before the caret, outside code. */
function readTrigger(editor: Editor, allowed: readonly TriggerChar[]): ActiveTrigger | null {
  const { selection } = editor.state;
  if (!selection.empty || !editor.isFocused) return null;
  const $from = selection.$from;
  if (!$from.parent.isTextblock || $from.parent.type.spec.code || editor.isActive('code'))
    return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, ATOM_PLACEHOLDER);
  const found = findTrigger(before);
  if (!found || !allowed.includes(found.char)) return null;
  return {
    char: found.char,
    query: found.query,
    from: $from.start() + found.offset,
    to: selection.from,
  };
}

const CONTENT_CLASSES = cn(
  // T3 sizing: starts at 2 lines, grows to 13, then scrolls. The -m-1/p-1 pair keeps the caret and
  // selection clear of the scroll edge without shifting the text.
  '-m-1 block min-h-[calc(2lh+0.5rem)] max-h-[calc(13lh+0.5rem)] overflow-y-auto overscroll-contain p-1',
  'whitespace-pre-wrap break-words bg-transparent text-sm leading-relaxed text-foreground caret-foreground outline-hidden',
  '[scrollbar-width:thin]',
  '[&_p]:m-0',
  '[&_strong]:font-semibold',
  '[&_h1]:mb-1 [&_h1]:mt-2 [&_h1]:text-xl [&_h1]:font-semibold first:[&_h1]:mt-0',
  '[&_h2]:mb-1 [&_h2]:mt-2 [&_h2]:text-lg [&_h2]:font-semibold first:[&_h2]:mt-0',
  '[&_h3]:mb-1 [&_h3]:mt-2 [&_h3]:text-base [&_h3]:font-semibold first:[&_h3]:mt-0',
  '[&_ul]:my-1 [&_ul]:list-disc [&_ul]:ps-5',
  '[&_ol]:my-1 [&_ol]:list-decimal [&_ol]:ps-5',
  '[&_li_p]:my-0',
  '[&_blockquote]:my-1 [&_blockquote]:border-s-2 [&_blockquote]:border-border [&_blockquote]:ps-3 [&_blockquote]:text-muted-foreground',
  '[&_code]:rounded [&_code]:bg-secondary [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.85em]',
  '[&_pre]:my-1 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-secondary [&_pre]:px-3 [&_pre]:py-2',
  '[&_pre_code]:bg-transparent [&_pre_code]:p-0',
  '[&_hr]:my-2 [&_hr]:border-border',
  '[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2',
);

/** Tiptap with StarterKit: bold, italic, strike, underline, code, links, headings, lists, quotes, code blocks, rules, undo. */
export function ComposerEditor({
  placeholder = 'Write a message…',
  autoFocus = false,
  className,
  onReady,
  onEmptyChange,
  triggers = [],
  onTriggerChange,
  onKeyDown,
  onDocChange,
  onFilesPasted,
  lastUserMessage,
  ariaLabel,
  plainBlocks = false,
}: ComposerEditorProps): ReactElement {
  // Editor callbacks are bound once at creation, so they read props through a ref.
  const latest = useRef({
    triggers,
    onTriggerChange,
    onKeyDown,
    onDocChange,
    onFilesPasted,
    lastUserMessage,
  });
  latest.current = {
    triggers,
    onTriggerChange,
    onKeyDown,
    onDocChange,
    onFilesPasted,
    lastUserMessage,
  };
  const editorRef = useRef<Editor | null>(null);
  const placeholderRef = useRef(placeholder);
  placeholderRef.current = placeholder;
  const lastTrigger = useRef<string>('null');
  const emitTrigger = (ed: Editor): void => {
    const next = latest.current.triggers.length ? readTrigger(ed, latest.current.triggers) : null;
    const key = JSON.stringify(next);
    if (key === lastTrigger.current) return;
    lastTrigger.current = key;
    latest.current.onTriggerChange?.(next);
  };

  const editor = useEditor({
    extensions: [
      // Links get their own extension: typing past one doesn't extend it, and
      // editing its text keeps the href in step (as in the AI composer).
      StarterKit.configure({
        link: false,
        ...(plainBlocks ? { heading: false, horizontalRule: false } : {}),
      }),
      LinkExtension.extend({ inclusive: false }).configure({
        openOnClick: false,
        autolink: true,
        HTMLAttributes: { rel: 'noopener noreferrer' },
      }),
      LinkSyncPlugin,
      Placeholder.configure({ placeholder: () => placeholderRef.current }),
      SlashCommandNode,
      ContextMention,
      VoiceShimmerMark,
    ],
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        class: CONTENT_CLASSES,
        role: 'textbox',
        // eslint-disable-next-line @typescript-eslint/naming-convention -- DOM attribute names
        'aria-multiline': 'true',
        // eslint-disable-next-line @typescript-eslint/naming-convention -- DOM attribute names
        'aria-label': ariaLabel ?? placeholder,
      },
      handleKeyDown: (_view, event) => {
        if (latest.current.onKeyDown?.(event)) return true;
        const current = editorRef.current;
        if (!current) return false;
        // Past the host's keys (and any open menu): ↑ recalls the last message, Esc clears.
        const recalled = latest.current.lastUserMessage;
        const action = composerKeyAction({
          key: event.key,
          menuOpen: false,
          isEmpty: current.isEmpty,
          lastUserMessage: recalled,
          modified: event.shiftKey || event.altKey || event.metaKey || event.ctrlKey,
          isComposing: event.isComposing,
        });
        if (action === 'recall-last' && recalled) {
          event.preventDefault();
          current.chain().setContent(textToDoc(recalled)).focus('end').run();
          return true;
        }
        if (action === 'clear') {
          event.preventDefault();
          event.stopPropagation();
          current.commands.clearContent(true);
          return true;
        }
        return false;
      },
      handlePaste: (_view, event) => {
        const pasted = latest.current.onFilesPasted;
        if (!pasted) return false;
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length > 0) {
          event.preventDefault();
          pasted(files);
          return true;
        }
        const large = largePasteFile(event.clipboardData?.getData('text') ?? '');
        if (large) {
          event.preventDefault();
          pasted([large]);
          return true;
        }
        return false;
      },
    },
    onCreate: ({ editor: created }) => {
      editorRef.current = created;
      onReady?.(created);
    },
    onUpdate: ({ editor: updated }) => {
      onEmptyChange?.(updated.isEmpty);
      latest.current.onDocChange?.(updated);
      emitTrigger(updated);
    },
    onSelectionUpdate: ({ editor: updated }) => emitTrigger(updated),
    onFocus: ({ editor: updated }) => emitTrigger(updated),
    onBlur: ({ editor: updated }) => emitTrigger(updated),
  });

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta('placeholder', placeholder));
  }, [editor, placeholder]);

  return <EditorContent editor={editor} className={className} />;
}

/**
 * Types "/" or "@" for the user, as the AI composer's "+" menu does. A command goes at
 * the start of the message (one already there is reopened, not stacked); "@" goes at
 * the caret, after a space when it would touch a word.
 */
export function openComposerTrigger(editor: Editor, char: '@' | '/'): void {
  if (char === '/') {
    const first = editor.state.doc.firstChild;
    const chip = first?.firstChild;
    if (chip?.type.name === SlashCommandNode.name) {
      const token = `/${String(chip.attrs['name'] ?? '')}`;
      editor
        .chain()
        .focus()
        .insertContentAt({ from: 1, to: 1 + chip.nodeSize }, token)
        .setTextSelection(1 + token.length)
        .run();
      return;
    }
    const existing = first
      ? /^\s*\/[^\s@#/]*/.exec(
          first.textBetween(0, first.content.size, undefined, ATOM_PLACEHOLDER),
        )
      : null;
    if (existing) {
      editor
        .chain()
        .focus()
        .setTextSelection(1 + existing[0].length)
        .run();
      return;
    }
    editor.chain().focus().insertContentAt(1, '/').setTextSelection(2).run();
    return;
  }
  const { $from } = editor.state.selection;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, ATOM_PLACEHOLDER);
  const lead = before === '' || /[\s(]$/.test(before) ? '' : ' ';
  editor.chain().focus().insertContent(`${lead}@`).run();
}

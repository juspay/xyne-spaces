import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { Node } from '@tiptap/core';
import { Slice, type Fragment } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { useEditor, EditorContent, type Editor, type JSONContent } from '@tiptap/react';
import Document from '@tiptap/extension-document';
import Text from '@tiptap/extension-text';
import Paragraph from '@tiptap/extension-paragraph';
import History from '@tiptap/extension-history';
import Placeholder from '@tiptap/extension-placeholder';
import { cn } from '../../../utils/classNames';
import { editablePieces } from './piiEditableText';
import { blurSaves, pastedStoredText, piiClipboardPayload, type EditClose } from './piiEditorRules';

const CHIP_NODE = 'piiTextChip';

/* eslint-disable @typescript-eslint/naming-convention */
/**
 * One hidden value inside plain text being edited: a chip that can be deleted as a whole and
 * never edited inside. `raw` is the exact stored run, written back unchanged on save.
 */
const PiiTextChip = Node.create({
  name: CHIP_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      raw: { default: '', rendered: false },
      label: { default: '', rendered: false },
    };
  },

  // Chips come from the stored text only; nothing pasted can create one.
  parseHTML() {
    return [];
  },

  renderHTML({ node }) {
    return ['span', { 'data-pii-text-chip': '' }, String(node.attrs['label'] ?? '')];
  },

  renderText({ node }) {
    return String(node.attrs['label'] ?? '');
  },
});
/* eslint-enable @typescript-eslint/naming-convention */

const toDoc = (stored: string, multiline: boolean): JSONContent => {
  const paragraphs: JSONContent[][] = [[]];
  for (const piece of editablePieces(stored)) {
    if (piece.kind === 'chip') {
      paragraphs[paragraphs.length - 1]?.push({
        type: CHIP_NODE,
        attrs: { raw: piece.raw, label: piece.label },
      });
      continue;
    }
    const lines = multiline ? piece.text.split('\n') : [piece.text.replace(/\n/g, ' ')];
    lines.forEach((line, index) => {
      if (index > 0) {
        paragraphs.push([]);
      }
      if (line) {
        paragraphs[paragraphs.length - 1]?.push({ type: 'text', text: line });
      }
    });
  }
  return {
    type: 'doc',
    content: paragraphs.map(content => ({ type: 'paragraph', content })),
  };
};

/** The stored text of a fragment of the document: chips as their stored runs, one line per paragraph. */
const fragmentToStored = (fragment: Fragment): string => {
  const lines: string[] = [];
  let inline = '';
  fragment.forEach(node => {
    if (node.isBlock) {
      let line = '';
      node.forEach(child => {
        line +=
          child.type.name === CHIP_NODE ? String(child.attrs['raw'] ?? '') : (child.text ?? '');
      });
      lines.push(line);
    } else {
      inline += node.type.name === CHIP_NODE ? String(node.attrs['raw'] ?? '') : (node.text ?? '');
    }
  });
  return lines.length > 0 ? lines.join('\n') : inline;
};

const putSelectionOnClipboard = (view: EditorView, event: Event, remove: boolean): boolean => {
  const clipboard = (event as ClipboardEvent).clipboardData;
  if (!clipboard || view.state.selection.empty) {
    return false;
  }
  const stored = fragmentToStored(view.state.selection.content().content);
  for (const [type, text] of Object.entries(piiClipboardPayload(stored))) {
    clipboard.setData(type, text);
  }
  event.preventDefault();
  if (remove) {
    view.dispatch(view.state.tr.deleteSelection().scrollIntoView());
  }
  return true;
};

const toStored = (editor: Editor): string => {
  const lines: string[] = [];
  editor.state.doc.forEach(paragraph => {
    let line = '';
    paragraph.forEach(node => {
      line += node.type.name === CHIP_NODE ? String(node.attrs['raw'] ?? '') : (node.text ?? '');
    });
    lines.push(line);
  });
  return lines.join('\n');
};

export interface PiiTextEditorProps {
  /** The stored text when editing starts; later changes come through `onChange`. */
  value: string;
  onChange: (stored: string) => void;
  /** Several lines (a description). Default: one line (a title). */
  multiline?: boolean;
  /** Enter on one line; Cmd/Ctrl+Enter with several lines. */
  onSubmit?: () => void;
  /** Escape. */
  onCancel?: () => void;
  onBlur?: () => void;
  autoFocus?: boolean;
  placeholder?: string;
  className?: string;
}

/**
 * A plain-text editor for text that holds hidden values (a ticket title or description). Each
 * hidden value shows as a chip, as in the message composer: it can be removed as a whole and
 * typed around, and a chip that is left alone is saved exactly as it was stored. The value is
 * never shown here; the read view has the control that shows it.
 */
export function PiiTextEditor({
  value,
  onChange,
  multiline = false,
  onSubmit,
  onCancel,
  onBlur,
  autoFocus = false,
  placeholder,
  className,
}: PiiTextEditorProps): ReactElement {
  const [initialDoc] = useState(() => toDoc(value, multiline));
  // How this edit ended; a blur after that is the editor closing, not the user leaving it.
  const closedBy = useRef<EditClose>(null);
  const cb = useRef({ onChange, onSubmit, onCancel, onBlur });
  cb.current = { onChange, onSubmit, onCancel, onBlur };

  const editor = useEditor({
    extensions: [
      Document,
      Paragraph,
      Text,
      History,
      Placeholder.configure({ placeholder: placeholder ?? '' }),
      PiiTextChip,
    ],
    content: initialDoc,
    onUpdate: ({ editor: current }) => cb.current.onChange(toStored(current)),
    onBlur: () => {
      if (blurSaves(closedBy.current)) {
        cb.current.onBlur?.();
      }
    },
    editorProps: {
      attributes: {
        class: cn(
          'pii-text-editor outline-hidden whitespace-pre-wrap wrap-break-word [&_p]:m-0',
          className,
        ),
      },
      handleKeyDown: (_view, event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          // Set before the parent unmounts the editor: the blur that follows must not save.
          closedBy.current = 'cancel';
          cb.current.onCancel?.();
          return true;
        }
        if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          closedBy.current = 'submit';
          cb.current.onSubmit?.();
          return true;
        }
        return false;
      },
      // Copy and cut carry the stored text (tokens included) under a private type, so a chip
      // that is cut and pasted back is the same chip; other apps get the placeholder text.
      handleDOMEvents: {
        copy: (view, event) => putSelectionOnClipboard(view, event, false),
        cut: (view, event) => putSelectionOnClipboard(view, event, true),
      },
      handlePaste: (view, event) => {
        const data = event.clipboardData;
        if (!data) {
          return false;
        }
        const { stored, fromChips } = pastedStoredText(type => data.getData(type), multiline);
        // Several lines of ordinary text into a description: the editor's own paste does that.
        if (!stored || (multiline && !fromChips)) {
          return false;
        }
        const pasted = view.state.schema.nodeFromJSON(toDoc(stored, multiline));
        view.dispatch(
          view.state.tr.replaceSelection(new Slice(pasted.content, 1, 1)).scrollIntoView(),
        );
        event.preventDefault();
        return true;
      },
    },
  });

  useEffect(() => {
    if (editor && autoFocus) {
      editor.commands.focus('end');
    }
  }, [editor, autoFocus]);

  return <EditorContent editor={editor} />;
}

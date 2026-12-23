import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { Node } from '@tiptap/core';
import { useEditor, EditorContent, type Editor, type JSONContent } from '@tiptap/react';
import Document from '@tiptap/extension-document';
import Text from '@tiptap/extension-text';
import Paragraph from '@tiptap/extension-paragraph';
import History from '@tiptap/extension-history';
import Placeholder from '@tiptap/extension-placeholder';
import { cn } from '../../../utils/classNames';
import { editablePieces } from './piiEditableText';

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
    onBlur: () => cb.current.onBlur?.(),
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
          cb.current.onCancel?.();
          return true;
        }
        if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          cb.current.onSubmit?.();
          return true;
        }
        return false;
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

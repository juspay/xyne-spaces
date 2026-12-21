import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowUp,
  Bold,
  Italic,
  Code,
  FileCode,
  LinkSlant,
  ListDefault,
  ListNumber,
  StrikeThrough,
  TextClear,
  TextQuote,
  MultipleCrossCancelDefault,
} from '@xyne/icons';
import { Highlighter } from 'lucide-react';
import type { MobileEditorToolbarProps } from './EditorToolbar.types';
import { Button } from '@/components/ui/Button';
import { Toggle } from '@/components/ui/Toggle';

/**
 * MobileEditorToolbar - Mobile-optimized formatting toolbar
 * - Shows inline horizontal toolbar overlapping the input icons
 * - Has a close button on the left to dismiss
 * - Appears when the Aa icon is clicked
 * - Uses exact same icons as desktop toolbar
 * - Has horizontal scroll for overflow
 */
export const MobileEditorToolbar: React.FC<MobileEditorToolbarProps> = ({
  editor,
  onClose,
  onSend,
  hasContent,
  isSending,
  disabled,
}) => {
  const [isActive, setIsActive] = useState({
    bold: false,
    italic: false,
    strike: false,
    highlight: false,
    code: false,
    codeBlock: false,
    link: false,
    blockquote: false,
    bulletList: false,
    orderedList: false,
  });

  useEffect(() => {
    if (!editor) return;

    const updateActiveStates = (): void => {
      setIsActive({
        bold: editor.isActive('bold'),
        italic: editor.isActive('italic'),
        strike: editor.isActive('strike'),
        highlight: editor.isActive('highlight'),
        code: editor.isActive('code'),
        codeBlock: editor.isActive('codeBlock'),
        link: editor.isActive('link'),
        blockquote: editor.isActive('blockquote'),
        bulletList: editor.isActive('bulletList'),
        orderedList: editor.isActive('orderedList'),
      });
    };

    updateActiveStates();
    editor.on('transaction', updateActiveStates);

    return (): void => {
      if (editor) {
        editor.off('transaction', updateActiveStates);
      }
    };
  }, [editor]);

  const handleBold = useCallback(() => {
    editor?.chain().focus().toggleBold().run();
  }, [editor]);

  const handleItalic = useCallback(() => {
    editor?.chain().focus().toggleItalic().run();
  }, [editor]);

  const handleStrikethrough = useCallback(() => {
    editor?.chain().focus().toggleStrike().run();
  }, [editor]);

  const handleHighlight = useCallback(() => {
    editor?.chain().focus().toggleHighlight().run();
  }, [editor]);

  const handleClearFormatting = useCallback(() => {
    editor?.chain().focus().clearNodes().unsetAllMarks().run();
  }, [editor]);

  const handleCode = useCallback(() => {
    editor?.chain().focus().toggleCode().run();
  }, [editor]);

  const handleCodeBlock = useCallback(() => {
    if (!editor) return;

    const { from, to } = editor.state.selection;

    if (from !== to) {
      const selectedText = editor.state.doc.textBetween(from, to, '\n', '\n');
      const isInCodeBlock = editor.isActive('codeBlock');

      if (isInCodeBlock) {
        editor.chain().focus().toggleCodeBlock().run();
      } else {
        editor
          .chain()
          .focus()
          .deleteRange({ from, to })
          .insertContent({
            type: 'codeBlock',
            attrs: { language: 'plaintext' },
            content: [{ type: 'text', text: selectedText }],
          })
          .run();
      }
    } else {
      editor.chain().focus().toggleCodeBlock().run();
    }
  }, [editor]);

  const handleLink = useCallback(() => {
    if (!editor) return;

    const previousUrl = editor.getAttributes('link')['href'] as string | undefined;
    const url = window.prompt('URL', previousUrl ?? '');

    if (url === null) return;
    if (url === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      return;
    }

    editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
  }, [editor]);

  const handleBulletList = useCallback(() => {
    editor?.chain().focus().toggleBulletList().run();
  }, [editor]);

  const handleOrderedList = useCallback(() => {
    editor?.chain().focus().toggleOrderedList().run();
  }, [editor]);

  const handleBlockquote = useCallback(() => {
    editor?.chain().focus().toggleBlockquote().run();
  }, [editor]);

  if (!editor) return null;

  const supportsHighlight = editor.extensionManager.extensions.some(
    extension => extension.name === 'highlight',
  );

  return (
    <div className='flex items-center gap-1 w-full overflow-hidden'>
      {/* Close Button - Fixed on left */}
      <Button
        variant='default'
        size='iconSm'
        type='button'
        onClick={onClose}
        data-track-category='MOBILE_EDITOR_TOOLBAR'
        data-track-name='CLOSE_TOOLBAR'
        className='rounded-full flex items-center justify-center shrink-0 mr-1'
        aria-label='Close formatting toolbar'
        onMouseDown={e => e.preventDefault()}
      >
        <MultipleCrossCancelDefault className='size-5' />
      </Button>

      {/* Scrollable toolbar icons */}
      <div className='flex items-center gap-1 overflow-x-auto scrollbar-hide flex-1'>
        {/* Bold */}
        <Toggle
          pressed={isActive.bold}
          size='icon-sm'
          className='shrink-0'
          label='Bold'
          track={{ category: 'MOBILE_EDITOR_TOOLBAR', name: 'FORMAT_BOLD' }}
          onClick={handleBold}
          onMouseDown={e => e.preventDefault()}
        >
          <Bold className='h-4 w-4' />
        </Toggle>

        {/* Italic */}
        <Toggle
          pressed={isActive.italic}
          size='icon-sm'
          className='shrink-0'
          label='Italic'
          track={{ category: 'MOBILE_EDITOR_TOOLBAR', name: 'FORMAT_ITALIC' }}
          onClick={handleItalic}
          onMouseDown={e => e.preventDefault()}
        >
          <Italic className='h-4 w-4' />
        </Toggle>

        {/* Strikethrough */}
        <Toggle
          pressed={isActive.strike}
          size='icon-sm'
          className='shrink-0'
          label='Strikethrough'
          track={{ category: 'MOBILE_EDITOR_TOOLBAR', name: 'FORMAT_STRIKETHROUGH' }}
          onClick={handleStrikethrough}
          onMouseDown={e => e.preventDefault()}
        >
          <StrikeThrough className='h-4 w-4' />
        </Toggle>

        {supportsHighlight && (
          <Toggle
            pressed={isActive.highlight}
            size='icon-sm'
            className='shrink-0'
            label='Highlight'
            track={{ category: 'MOBILE_EDITOR_TOOLBAR', name: 'FORMAT_HIGHLIGHT' }}
            onClick={handleHighlight}
            onMouseDown={e => e.preventDefault()}
          >
            <Highlighter className='h-4 w-4' />
          </Toggle>
        )}

        {/* Clear Formatting */}
        <Button
          variant='ghost'
          size='iconSm'
          type='button'
          onClick={handleClearFormatting}
          data-track-category='MOBILE_EDITOR_TOOLBAR'
          data-track-name='CLEAR_FORMATTING'
          className='size-7 shrink-0'
          aria-label='Clear formatting'
          onMouseDown={e => e.preventDefault()}
        >
          <TextClear className='size-4 h-4 w-4' />
        </Button>

        {/* Inline Code */}
        <Toggle
          pressed={isActive.code}
          size='icon-sm'
          className='shrink-0'
          label='Inline code'
          track={{ category: 'MOBILE_EDITOR_TOOLBAR', name: 'FORMAT_INLINE_CODE' }}
          onClick={handleCode}
          onMouseDown={e => e.preventDefault()}
        >
          <Code className='h-4 w-4' />
        </Toggle>

        {/* Separator */}
        <div className='h-4 w-px bg-border mx-1 shrink-0' aria-hidden='true' />

        {/* Code Block */}
        <Toggle
          pressed={isActive.codeBlock}
          size='icon-sm'
          className='shrink-0'
          label='Code block'
          track={{ category: 'MOBILE_EDITOR_TOOLBAR', name: 'FORMAT_CODE_BLOCK' }}
          onClick={handleCodeBlock}
          onMouseDown={e => e.preventDefault()}
        >
          <FileCode className='h-4 w-4' />
        </Toggle>

        {/* Link */}
        <Toggle
          pressed={isActive.link}
          size='icon-sm'
          className='shrink-0'
          label='Insert link'
          track={{ category: 'MOBILE_EDITOR_TOOLBAR', name: 'OPEN_LINK_PROMPT' }}
          onClick={handleLink}
          onMouseDown={e => e.preventDefault()}
        >
          <LinkSlant className='h-4 w-4' />
        </Toggle>

        {/* Separator */}
        <div className='h-4 w-px bg-border mx-1 shrink-0' aria-hidden='true' />

        {/* Blockquote */}
        <Toggle
          pressed={isActive.blockquote}
          size='icon-sm'
          className='shrink-0'
          label='Quote'
          track={{ category: 'MOBILE_EDITOR_TOOLBAR', name: 'FORMAT_BLOCKQUOTE' }}
          onClick={handleBlockquote}
          onMouseDown={e => e.preventDefault()}
        >
          <TextQuote className='h-4 w-4' />
        </Toggle>

        {/* Bullet List */}
        <Toggle
          pressed={isActive.bulletList}
          size='icon-sm'
          className='shrink-0'
          label='Bullet list'
          track={{ category: 'MOBILE_EDITOR_TOOLBAR', name: 'FORMAT_BULLET_LIST' }}
          onClick={handleBulletList}
          onMouseDown={e => e.preventDefault()}
        >
          <ListDefault className='h-4 w-4' />
        </Toggle>

        {/* Ordered List */}
        <Toggle
          pressed={isActive.orderedList}
          size='icon-sm'
          className='shrink-0'
          label='Numbered list'
          track={{ category: 'MOBILE_EDITOR_TOOLBAR', name: 'FORMAT_NUMBERED_LIST' }}
          onClick={handleOrderedList}
          onMouseDown={e => e.preventDefault()}
        >
          <ListNumber className='h-4 w-4' />
        </Toggle>
      </div>

      {/* Send button - Always visible on right */}
      <Button
        variant={hasContent ? 'default' : 'secondary'}
        size='icon'
        type='button'
        onClick={onSend}
        data-track-category='MOBILE_EDITOR_TOOLBAR'
        data-track-name='SEND_MESSAGE'
        disabled={disabled || isSending || !hasContent}
        className='duration-300 rounded-full shrink-0 ml-1'
        aria-label='Send message'
        data-testid='send-message-button'
      >
        <ArrowUp className='size-5' strokeWidth={2.5} />
      </Button>
    </div>
  );
};

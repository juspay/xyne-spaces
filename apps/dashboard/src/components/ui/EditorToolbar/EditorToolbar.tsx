import { useCallback, useEffect, useRef, useState } from 'react';
import { Tooltip } from '../Tooltip';
import {
  Bold,
  CheckTickSquare,
  Italic,
  Underline as UnderlineIcon,
  Code,
  FileCode,
  PhotoImageDefault,
  LinkSlant,
  ListDefault,
  ListNumber,
  StrikeThrough,
  TextClear,
  TextQuote,
} from '@xyne/icons';
import { Highlighter } from 'lucide-react';
import type { EditorToolbarProps } from './EditorToolbar.types';
import { LinkDialog, useLinkDialog } from './LinkDialog';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';
import { Button } from '@/components/ui/Button';
import { Toggle } from '@/components/ui/Toggle';
import Input from '../Input/Input';

export const EditorToolbar: React.FC<EditorToolbarProps> = ({
  editor,
  showImageUpload = false,
  rightSlot,
  variant = 'default',
}) => {
  const [isActive, setIsActive] = useState({
    bold: false,
    italic: false,
    strike: false,
    underline: false,
    highlight: false,
    code: false,
    codeBlock: false,
    link: false,
    blockquote: false,
    bulletList: false,
    orderedList: false,
    taskList: false,
  });
  const linkDialog = useLinkDialog(editor);
  const [imageOpen, setImageOpen] = useState(false);
  const [imageUrl, setImageUrl] = useState('');
  const [imageTab, setImageTab] = useState<'url' | 'upload'>('upload');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imagePopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!editor) return;

    const updateActiveStates = (): void => {
      setIsActive({
        bold: editor.isActive('bold'),
        italic: editor.isActive('italic'),
        strike: editor.isActive('strike'),
        underline: editor.isActive('underline'),
        highlight: editor.isActive('highlight'),
        code: editor.isActive('code'),
        codeBlock: editor.isActive('codeBlock'),
        link: editor.isActive('link'),
        blockquote: editor.isActive('blockquote'),
        bulletList: editor.isActive('bulletList'),
        orderedList: editor.isActive('orderedList'),
        taskList: editor.isActive('taskList'),
      });
    };

    updateActiveStates();
    editor.on('transaction', updateActiveStates);

    return (): void => {
      editor.off('transaction', updateActiveStates);
    };
  }, [editor]);

  useEffect(() => {
    if (!imageOpen) return;
    const handler = (e: MouseEvent): void => {
      if (imagePopoverRef.current && !imagePopoverRef.current.contains(e.target as Node)) {
        setImageOpen(false);
        setImageUrl('');
      }
    };
    document.addEventListener('mousedown', handler);
    return (): void => document.removeEventListener('mousedown', handler);
  }, [imageOpen]);

  const handleBold = useCallback(() => {
    editor?.chain().focus().toggleBold().run();
  }, [editor]);

  const handleItalic = useCallback(() => {
    editor?.chain().focus().toggleItalic().run();
  }, [editor]);

  const handleStrikethrough = useCallback(() => {
    editor?.chain().focus().toggleStrike().run();
  }, [editor]);

  const handleClearFormatting = useCallback(() => {
    editor?.chain().focus().clearNodes().unsetAllMarks().run();
  }, [editor]);

  const handleUnderline = useCallback(() => {
    editor?.chain().focus().toggleUnderline().run();
  }, [editor]);

  const handleHighlight = useCallback(() => {
    editor?.chain().focus().toggleHighlight().run();
  }, [editor]);

  const handleCode = useCallback(() => {
    editor?.chain().focus().toggleCode().run();
  }, [editor]);

  const handleCodeBlock = useCallback(() => {
    if (!editor) return;

    const { from, to } = editor.state.selection;

    // If there's a selection, create a single code block for the entire selection
    if (from !== to) {
      // Get the selected text, preserving newlines
      const selectedText = editor.state.doc.textBetween(from, to, '\n', '\n');

      // Check if the selection is already in a code block
      const isInCodeBlock = editor.isActive('codeBlock');

      if (isInCodeBlock) {
        // If already in a code block, just toggle it off
        editor.chain().focus().toggleCodeBlock().run();
      } else {
        // If not in a code block, replace the selection with a code block containing only the selected text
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
      // If no selection, use the default toggle behavior
      editor.chain().focus().toggleCodeBlock().run();
    }
  }, [editor]);

  const handleBulletList = useCallback(() => {
    editor?.chain().focus().toggleBulletList().run();
  }, [editor]);

  const handleOrderedList = useCallback(() => {
    editor?.chain().focus().toggleOrderedList().run();
  }, [editor]);

  const handleTaskList = useCallback(() => {
    if (!editor?.extensionManager.extensions.some(ext => ext.name === 'taskList')) return;
    editor.chain().focus().toggleTaskList().run();
  }, [editor]);

  const hasTaskListExtension = Boolean(
    editor?.extensionManager.extensions.some(ext => ext.name === 'taskList'),
  );

  const handleBlockquote = useCallback(() => {
    editor?.chain().focus().toggleBlockquote().run();
  }, [editor]);

  const insertImageFromUrl = useCallback(() => {
    if (!editor || !imageUrl.trim()) return;
    editor.chain().focus().setImage({ src: imageUrl.trim() }).run();
    setImageUrl('');
    setImageOpen(false);
  }, [editor, imageUrl]);

  const handleImageFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file || !editor) return;
      const reader = new FileReader();
      reader.onload = ev => {
        const src = ev.target?.result as string;
        editor.chain().focus().setImage({ src }).run();
        setImageOpen(false);
      };
      reader.readAsDataURL(file);
      // reset so the same file can be re-selected
      e.target.value = '';
    },
    [editor],
  );

  if (!editor) return null;

  const supportsHighlight = editor.extensionManager.extensions.some(
    extension => extension.name === 'highlight',
  );

  // Compact rows keep the 28 × 32 box their Clear formatting button has; the default row is the 28 square.
  const compactWidth = variant === 'compact' ? 'w-8' : undefined;

  return (
    <>
      {/* Link Hover Tooltip */}
      <div className='border-border'>
        <div
          className={
            variant === 'compact'
              ? 'flex items-center gap-[10px] px-3 py-2 rounded-xl'
              : 'flex items-center gap-1 px-1.5 pt-2 rounded-t-xl'
          }
        >
          <Tooltip content='Bold (⌘B)' delayDuration={1000} skipDelayDuration={1000}>
            <Toggle
              pressed={isActive.bold}
              size='icon-sm'
              className={compactWidth}
              label='Bold'
              track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_BOLD' }}
              onClick={handleBold}
              onMouseDown={e => e.preventDefault()}
            >
              <Bold className='h-4 w-4' />
            </Toggle>
          </Tooltip>

          <Tooltip content='Italic (⌘I)' delayDuration={1000} skipDelayDuration={1000}>
            <Toggle
              pressed={isActive.italic}
              size='icon-sm'
              className={compactWidth}
              label='Italic'
              track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_ITALIC' }}
              onClick={handleItalic}
            >
              <Italic className='h-4 w-4' />
            </Toggle>
          </Tooltip>

          <Tooltip content='Underline (⌘U)' delayDuration={1000} skipDelayDuration={1000}>
            <Toggle
              pressed={isActive.underline}
              size='icon-sm'
              className={compactWidth}
              label='Underline'
              track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_UNDERLINE' }}
              onClick={handleUnderline}
            >
              <UnderlineIcon className='h-4 w-4' />
            </Toggle>
          </Tooltip>

          <Tooltip content='Strikethrough (⌘⇧X)' delayDuration={1000} skipDelayDuration={1000}>
            <Toggle
              pressed={isActive.strike}
              size='icon-sm'
              className={compactWidth}
              label='Strikethrough'
              track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_STRIKETHROUGH' }}
              onClick={handleStrikethrough}
            >
              <StrikeThrough className='h-4 w-4' />
            </Toggle>
          </Tooltip>

          {supportsHighlight && (
            <Tooltip content='Highlight (⌘⇧H)' delayDuration={1000} skipDelayDuration={1000}>
              <Toggle
                pressed={isActive.highlight}
                size='icon-sm'
                className={compactWidth}
                label='Highlight'
                track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_HIGHLIGHT' }}
                onClick={handleHighlight}
                onMouseDown={e => e.preventDefault()}
              >
                <Highlighter className='h-4 w-4' />
              </Toggle>
            </Tooltip>
          )}

          <Tooltip content='Clear Formatting (⌘\\)' delayDuration={1000} skipDelayDuration={1000}>
            <Button
              variant='ghost'
              size={variant === 'compact' ? 'icon' : 'icon-sm'}
              type='button'
              onClick={handleClearFormatting}
              data-track-category='EDITOR_TOOLBAR'
              data-track-name='CLEAR_FORMATTING'
              onMouseDown={e => e.preventDefault()}
              className={variant === 'compact' ? 'h-7 w-8' : undefined}
              aria-label='Clear formatting'
            >
              <TextClear className='size-4 h-4 w-4' />
            </Button>
          </Tooltip>

          {variant === 'default' && (
            <>
              <Tooltip content='Inline Code (⌘E)' delayDuration={1000} skipDelayDuration={1000}>
                <Toggle
                  pressed={isActive.code}
                  size='icon-sm'
                  className={compactWidth}
                  label='Inline code'
                  track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_INLINE_CODE' }}
                  onClick={handleCode}
                  onMouseDown={e => e.preventDefault()}
                >
                  <Code className='h-4 w-4' />
                </Toggle>
              </Tooltip>

              <Tooltip content='Code Block (⌘⇧E)' delayDuration={1000} skipDelayDuration={1000}>
                <Toggle
                  pressed={isActive.codeBlock}
                  size='icon-sm'
                  className={compactWidth}
                  label='Code block'
                  track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_CODE_BLOCK' }}
                  onClick={handleCodeBlock}
                >
                  <FileCode className='h-4 w-4' />
                </Toggle>
              </Tooltip>
            </>
          )}

          {variant === 'compact' && <div className='w-px h-4 bg-border' />}

          <LinkDialog
            {...linkDialog}
            trigger={
              <Tooltip content='Insert Link (⌘K)' delayDuration={1000} skipDelayDuration={1000}>
                <Toggle
                  pressed={isActive.link}
                  size='icon-sm'
                  className={compactWidth}
                  label='Insert link'
                  track={{ category: 'EDITOR_TOOLBAR', name: 'OPEN_LINK_DIALOG' }}
                  onClick={linkDialog.openDialog}
                >
                  <LinkSlant className='h-4 w-4' />
                </Toggle>
              </Tooltip>
            }
          />

          {showImageUpload && (
            <div ref={imagePopoverRef} className='relative'>
              <input
                ref={fileInputRef}
                type='file'
                accept='image/*'
                className='hidden'
                onChange={handleImageFileChange}
              />
              <Tooltip content='Insert Image' delayDuration={1000} skipDelayDuration={1000}>
                <Button
                  variant='ghost'
                  size={variant === 'compact' ? 'icon' : 'icon-sm'}
                  type='button'
                  onClick={() => {
                    setImageTab('upload');
                    setImageOpen(prev => !prev);
                  }}
                  data-track-category='EDITOR_TOOLBAR'
                  data-track-name='OPEN_IMAGE_MENU'
                  className={variant === 'compact' ? 'h-7 w-8' : undefined}
                  aria-label='Insert image'
                  aria-haspopup='dialog'
                  aria-expanded={imageOpen}
                >
                  <PhotoImageDefault className='h-4 w-4' />
                </Button>
              </Tooltip>

              {imageOpen && (
                <div className='absolute top-full left-0 mt-1 z-50 bg-popover border border-border rounded-xl shadow-lg w-64 overflow-hidden'>
                  {/* Tabs */}
                  {/* Each tab fills half the popover; the rule is an inset shadow under them */}
                  <Tabs
                    value={imageTab}
                    onValueChange={value => setImageTab(value as 'url' | 'upload')}
                  >
                    <TabsList
                      variant='line'
                      size='sm'
                      aria-label='Image source'
                      className='w-full shadow-[inset_0_-1px_0_0_--theme(--color-border)]'
                    >
                      <TabsTrigger
                        value='upload'
                        data-track-category='EDITOR_TOOLBAR'
                        data-track-name='IMAGE_TAB_UPLOAD'
                      >
                        Upload
                      </TabsTrigger>
                      <TabsTrigger
                        value='url'
                        data-track-category='EDITOR_TOOLBAR'
                        data-track-name='IMAGE_TAB_URL'
                      >
                        URL
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>

                  <div className='p-3'>
                    {imageTab === 'upload' ? (
                      <Button
                        variant='ghost'
                        size='default'
                        type='button'
                        onClick={() => fileInputRef.current?.click()}
                        data-track-category='EDITOR_TOOLBAR'
                        data-track-name='IMAGE_CHOOSE_FROM_DEVICE'
                        className='justify-start text-xs w-full flex items-center gap-2'
                      >
                        <PhotoImageDefault className='size-4 h-4 w-4 shrink-0' />
                        Choose from device
                      </Button>
                    ) : (
                      <div className='space-y-2'>
                        <Input
                          size='default'
                          type='url'
                          value={imageUrl}
                          onChange={e => setImageUrl(e.target.value)}
                          onKeyDown={e => e.key === 'Enter' && insertImageFromUrl()}
                          placeholder='https://example.com/image.png'
                          autoFocus // eslint-disable-line jsx-a11y/no-autofocus
                        />
                        <Button
                          variant='default'
                          size='sm'
                          type='button'
                          onClick={insertImageFromUrl}
                          data-track-category='EDITOR_TOOLBAR'
                          data-track-name='INSERT_IMAGE_FROM_URL'
                          disabled={!imageUrl.trim()}
                          className='text-xs w-full transition-opacity'
                        >
                          Insert
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {variant === 'compact' && <div className='w-px h-4 bg-border' />}

          {variant === 'default' && (
            <Tooltip content='Blockquote (⌘⇧B)' delayDuration={1000} skipDelayDuration={1000}>
              <Toggle
                pressed={isActive.blockquote}
                size='icon-sm'
                className={compactWidth}
                label='Quote'
                track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_BLOCKQUOTE' }}
                onClick={handleBlockquote}
              >
                <TextQuote className='h-4 w-4' />
              </Toggle>
            </Tooltip>
          )}

          <Tooltip content='Bullet List' delayDuration={1000} skipDelayDuration={1000}>
            <Toggle
              pressed={isActive.bulletList}
              size='icon-sm'
              className={compactWidth}
              label='Bullet list'
              track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_BULLET_LIST' }}
              onClick={handleBulletList}
            >
              <ListDefault className='h-4 w-4' />
            </Toggle>
          </Tooltip>

          <Tooltip content='Numbered List' delayDuration={1000} skipDelayDuration={1000}>
            <Toggle
              pressed={isActive.orderedList}
              size='icon-sm'
              className={compactWidth}
              label='Numbered list'
              track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_NUMBERED_LIST' }}
              onClick={handleOrderedList}
            >
              <ListNumber className='h-4 w-4' />
            </Toggle>
          </Tooltip>

          {rightSlot && (
            <>
              <div className='mx-1 h-4 w-px bg-border' />
              {rightSlot}
            </>
          )}

          {variant === 'compact' && hasTaskListExtension && (
            <Tooltip content='Task List' delayDuration={1000} skipDelayDuration={1000}>
              <Toggle
                pressed={isActive.taskList}
                size='icon-sm'
                className={compactWidth}
                label='Task list'
                track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_TASK_LIST' }}
                onClick={handleTaskList}
              >
                <CheckTickSquare className='h-4 w-4' />
              </Toggle>
            </Tooltip>
          )}

          {variant === 'compact' && (
            <Tooltip content='Blockquote (⌘⇧B)' delayDuration={1000} skipDelayDuration={1000}>
              <Toggle
                pressed={isActive.blockquote}
                size='icon-sm'
                className={compactWidth}
                label='Quote'
                track={{ category: 'EDITOR_TOOLBAR', name: 'FORMAT_BLOCKQUOTE' }}
                onClick={handleBlockquote}
              >
                <TextQuote className='h-4 w-4' />
              </Toggle>
            </Tooltip>
          )}
        </div>
      </div>
    </>
  );
};

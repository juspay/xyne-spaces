import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { ArrowUp, Square } from 'lucide-react';

import { cn } from '../../../utils/classNames';
import { MAX_TEXTAREA_HEIGHT_PX } from './clawChat.constants';
import { Button } from '@/components/ui/Button';

interface ComposerProps {
  isStreaming: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}

export function Composer({ isStreaming, onSend, onStop }: ComposerProps): ReactElement {
  const [value, setValue] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const rafId = requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return (): void => cancelAnimationFrame(rafId);
  }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT_PX)}px`;
  }, [value]);

  const handleSubmit = (): void => {
    const trimmed = value.trim();
    if (!trimmed || isStreaming) return;
    onSend(trimmed);
    setValue('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter while an IME (CJK input) is composing commits the candidate, not the
    // message. keyCode 229 covers Safari's composition-ending keydown.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const canSend = value.trim().length > 0 && !isStreaming;

  return (
    <div className='shrink-0 border-t border-border p-2'>
      <div
        className={cn(
          'flex items-center gap-2 rounded-xl border border-input bg-background px-2.5 py-2',
          'focus-within:ring-2 focus-within:ring-ring/50',
        )}
      >
        <textarea
          ref={textareaRef}
          value={value}
          onChange={e => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder='Ask Claw...'
          rows={1}
          data-track-category='CLAW_CHAT'
          data-track-name='COMPOSER_INPUT'
          className={cn(
            'flex-1 resize-none bg-transparent text-sm text-foreground outline-hidden',
            'placeholder:text-muted-foreground max-h-32',
          )}
        />
        {isStreaming ? (
          <Button
            variant='secondary'
            size='iconSm'
            type='button'
            onClick={onStop}
            aria-label='Stop generating'
            data-track-category='CLAW_CHAT'
            data-track-name='STOP_GENERATION'
            className='flex shrink-0 items-center justify-center rounded-full size-7'
          >
            <Square className='size-3 fill-current' />
          </Button>
        ) : (
          <Button
            type='button'
            variant={canSend ? 'default' : 'secondary'}
            size='iconSm'
            onClick={handleSubmit}
            disabled={!canSend}
            aria-label='Send message'
            data-ph-capture-attribute-track-id='claw_send_message'
            data-track-category='CLAW_CHAT'
            data-track-name='SEND_MESSAGE'
            className='size-7 shrink-0 rounded-full'
          >
            <ArrowUp className='size-4' />
          </Button>
        )}
      </div>
    </div>
  );
}

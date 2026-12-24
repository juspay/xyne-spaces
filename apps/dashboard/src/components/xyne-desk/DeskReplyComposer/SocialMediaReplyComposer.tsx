import { stripDlpTokens } from '@xyne/shared';
import { ReactElement, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiInstance } from '../../../services/clients/apiClient';
import { getApiErrorMessage } from '../../../utils/apiError';
import { useEmailDraftOperations, type EmailDraftRecord } from '../../../hooks/useEmailDraft';

interface SocialMediaReplyComposerProps {
  conversationId: string;
  channelId?: string | null;
  drafts?: readonly EmailDraftRecord[];
  replyBasePath: string;
  placeholder: string;
  maxLength?: number;
  trackingCategory: string;
}

/**
 * The text of a stored draft, for the plain textarea: line breaks kept, tags gone, entities read
 * once. The HTML parser does this (nothing in it runs), where a chain of replacements can leave a
 * tag behind or decode `&amp;lt;` twice. A hidden-value token becomes its placeholder (`[PHONE]`).
 */
function toPlainText(value: string): string {
  const doc = new DOMParser().parseFromString(stripDlpTokens(value), 'text/html');
  doc.querySelectorAll('br').forEach(lineBreak => lineBreak.replaceWith('\n'));
  doc.querySelectorAll('p').forEach(paragraph => paragraph.append('\n'));
  return (doc.body.textContent ?? '').replace(/\u00a0/g, ' ').trim();
}

export const SocialMediaReplyComposer = ({
  conversationId,
  channelId,
  drafts,
  replyBasePath,
  placeholder,
  maxLength,
  trackingCategory,
}: SocialMediaReplyComposerProps): ReactElement => {
  const [content, setContent] = useState('');
  const [sending, setSending] = useState(false);
  const loadedDraftRef = useRef('');
  const { deleteDraft, latestDraft: draft } = useEmailDraftOperations(
    conversationId,
    channelId,
    drafts,
  );

  useEffect(() => {
    const nextDraft = draft?.draftContent ?? '';
    if (nextDraft === loadedDraftRef.current) return;
    loadedDraftRef.current = nextDraft;
    setContent(toPlainText(nextDraft));
  }, [draft?.draftContent]);

  const handleSend = useCallback(async () => {
    const body = content.trim();
    if (!body || sending || (maxLength !== undefined && body.length > maxLength)) return;

    setSending(true);
    try {
      await apiInstance.post(`${replyBasePath}/${conversationId}/reply`, { body });
      setContent('');
      loadedDraftRef.current = '';
      deleteDraft();
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Failed to send reply'));
    } finally {
      setSending(false);
    }
  }, [content, conversationId, deleteDraft, maxLength, replyBasePath, sending]);

  const canSend =
    content.trim().length > 0 &&
    (maxLength === undefined || content.length <= maxLength) &&
    !sending;

  return (
    <div className='px-4 py-3 border-t border-border'>
      <div className='overflow-hidden rounded-lg border border-input bg-card focus-within:border-ring'>
        <textarea
          value={content}
          onChange={event => setContent(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void handleSend();
            }
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          rows={3}
          className='block min-h-20 max-h-48 w-full resize-y bg-transparent px-3 py-2 text-sm text-foreground outline-hidden placeholder:text-muted-foreground'
          data-track-category={trackingCategory}
          data-track-name='compose-reply'
        />
        <div className='flex items-center justify-end gap-2 border-t border-border/50 p-2'>
          {maxLength !== undefined && (
            <span
              className={`text-xs ${
                content.length > maxLength ? 'text-destructive' : 'text-muted-foreground'
              }`}
            >
              {content.length}/{maxLength}
            </span>
          )}
          <button
            type='button'
            onClick={() => void handleSend()}
            disabled={!canSend}
            className={`rounded-md p-2 transition-all ${
              canSend
                ? 'bg-primary text-primary-foreground hover:bg-primary/90'
                : 'cursor-not-allowed bg-muted text-muted-foreground opacity-50'
            }`}
            data-track-category={trackingCategory}
            data-track-name='send-reply'
            aria-label='Send reply'
            data-ph-capture-attribute-track-id='desk_send_social_reply'
          >
            {sending ? <Loader2 size={16} className='animate-spin' /> : <ArrowUp size={16} />}
          </button>
        </div>
      </div>
    </div>
  );
};

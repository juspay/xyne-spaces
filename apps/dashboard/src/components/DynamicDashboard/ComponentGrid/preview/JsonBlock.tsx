import { ReactElement, useMemo } from 'react';
import hljs from 'highlight.js';
import { Braces, Check, Copy } from 'lucide-react';
import { useCopyButton } from '../../../../hooks/useCopyButton';
import { Button } from '@/components/ui/Button';

interface JsonBlockProps {
  value: unknown;
  title: string;
  subtitle?: string;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const JsonBlock = ({ value, title, subtitle }: JsonBlockProps): ReactElement => {
  const text = useMemo(() => JSON.stringify(value ?? {}, null, 2), [value]);
  const html = useMemo(() => {
    try {
      return hljs.highlight(text, { language: 'json' }).value;
    } catch {
      return escapeHtml(text);
    }
  }, [text]);
  const { copied, copy } = useCopyButton();

  return (
    <div className='flex flex-col h-full min-h-0'>
      <div className='flex items-center justify-between px-3.5 py-2 border-b border-xyne-gray-100 bg-xyne-gray-50/60'>
        <div className='flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-widest text-xyne-gray-500'>
          <Braces size={13} />
          {title}
          {subtitle && (
            <span className='ml-1 normal-case tracking-normal font-normal text-xyne-gray-400'>
              · {subtitle}
            </span>
          )}
        </div>
        <Button
          variant='outline'
          size='sm'
          type='button'
          onClick={() => copy(text)}
          className='text-[12px] inline-flex items-center gap-1.5 h-7'
          data-track-category='DYNAMIC_DASHBOARD'
          data-track-name='Copy_Component_Plan'
        >
          {copied ? (
            <>
              <Check size={13} className='text-xyne-green-600 size-[13px]' /> Copied
            </>
          ) : (
            <>
              <Copy className='size-[13px]' size={13} /> Copy
            </>
          )}
        </Button>
      </div>
      <pre
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: html }}
        className='flex-1 min-h-0 overflow-auto px-4 py-3.5 text-[12.5px] leading-[1.65] font-mono text-xyne-gray-700 whitespace-pre-wrap wrap-break-word'
      />
    </div>
  );
};

export default JsonBlock;

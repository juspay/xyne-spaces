import { ReactElement, ReactNode, useEffect, useState } from 'react';
import type { Highlighter } from 'shiki';
import { Button } from '@xyne/ui/components/button';
import { CheckTickSingle, CopyDefault } from '@xyne/icons';
import { Input } from '@/components/ui/Input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { Switch } from '@/components/ui/Switch';
import { cn } from '@/utils/classNames';

/** Shared building blocks for every component playground: a settings panel, a preview canvas and a code view. */

export const ControlGroup = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}): ReactElement => (
  <fieldset className='flex flex-col gap-3 border-b border-border px-4 py-4 last:border-b-0'>
    <legend className='contents'>
      <span className='text-xs font-semibold tracking-wide text-muted-foreground uppercase'>
        {title}
      </span>
    </legend>
    {children}
  </fieldset>
);

const Row = ({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string | undefined;
  children: ReactNode;
}): ReactElement => (
  <div className='flex flex-col gap-1.5'>
    <span className='text-sm font-medium text-foreground'>{label}</span>
    {children}
    {hint && <span className='text-xs text-muted-foreground'>{hint}</span>}
  </div>
);

interface SelectControlProps<T extends string> {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (value: T) => void;
  hint?: string | undefined;
}

export function SelectControl<T extends string>({
  label,
  value,
  options,
  onChange,
  hint,
}: SelectControlProps<T>): ReactElement {
  return (
    <Row label={label} hint={hint}>
      <Select value={value} onValueChange={v => onChange(v as T)}>
        <SelectTrigger size='sm' aria-label={label} className='w-full'>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(o => (
            <SelectItem key={o} value={o}>
              {o}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Row>
  );
}

export const ToggleControl = ({
  label,
  checked,
  onChange,
  hint,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  hint?: string;
  disabled?: boolean;
}): ReactElement => (
  <div className='flex flex-col gap-1'>
    <div className='flex items-center justify-between gap-3'>
      <span
        className={cn(
          'text-sm font-medium',
          disabled ? 'text-muted-foreground' : 'text-foreground',
        )}
      >
        {label}
      </span>
      <Switch
        checked={checked}
        onCheckedChange={onChange}
        aria-label={label}
        disabled={disabled ?? false}
        data-track-category='ComponentsPlayground'
        data-track-name={`Toggle ${label}`}
      />
    </div>
    {hint && <span className='text-xs text-muted-foreground'>{hint}</span>}
  </div>
);

export const TextControl = ({
  label,
  value,
  onChange,
  placeholder,
  hint,
  mono,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  mono?: boolean;
}): ReactElement => (
  <Row label={label} hint={hint}>
    <Input
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={label}
      className={cn('h-8 text-sm', mono && 'font-mono text-xs')}
    />
  </Row>
);

export const CANVASES = ['background', 'muted', 'checkerboard'] as const;
export type Canvas = (typeof CANVASES)[number];

const CANVAS_CLASS: Record<Canvas, string> = {
  background: 'bg-background',
  muted: 'bg-muted',
  checkerboard:
    'bg-background bg-[conic-gradient(var(--color-muted)_25%,transparent_0_50%,var(--color-muted)_0_75%,transparent_0)] bg-size-[16px_16px]',
};

export const PreviewCanvas = ({
  canvas,
  children,
}: {
  canvas: Canvas;
  children: ReactNode;
}): ReactElement => (
  <div
    data-inspect-root
    className={cn(
      'flex min-h-56 items-center justify-center rounded-lg border border-border p-10',
      CANVAS_CLASS[canvas],
    )}
  >
    {children}
  </div>
);

// shadcn's docs theme: Shiki with GitHub Light Default and GitHub Dark Default. Both colours
// go out as CSS variables, and the page theme picks one (see the <code> classes below).
let highlighter: Promise<Highlighter> | undefined;
const getHighlighter = (): Promise<Highlighter> =>
  (highlighter ??= import('shiki').then(({ createHighlighter }) =>
    createHighlighter({ themes: ['github-light-default', 'github-dark-default'], langs: ['tsx'] }),
  ));

export const CodeBlock = ({ code }: { code: string }): ReactElement => {
  const [copied, setCopied] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void getHighlighter().then(h => {
      if (!live) return;
      setHtml(
        h.codeToHtml(code, {
          lang: 'tsx',
          themes: { light: 'github-light-default', dark: 'github-dark-default' },
          defaultColor: false,
          structure: 'inline',
        }),
      );
    });
    return () => {
      live = false;
    };
  }, [code]);
  const copy = (): void => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className='relative rounded-lg border border-border bg-muted/40'>
      <Button
        variant='ghost'
        size='icon'
        onClick={copy}
        aria-label={copied ? 'Copied' : 'Copy code'}
        className='absolute top-2 right-2'
      >
        {copied ? <CheckTickSingle /> : <CopyDefault />}
      </Button>
      <pre className='overflow-x-auto p-4 pr-12 font-mono text-xs leading-relaxed text-foreground select-text'>
        {html === null ? (
          <code>{code}</code>
        ) : (
          <code
            className='[&_span]:[font-family:inherit] [&_span]:text-(--shiki-light) in-data-[theme=midnight]:[&_span]:text-(--shiki-dark)'
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
      </pre>
    </div>
  );
};

export const Note = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='rounded-lg border border-border bg-muted/40 px-4 py-3 text-xs leading-relaxed text-muted-foreground'>
    {children}
  </div>
);

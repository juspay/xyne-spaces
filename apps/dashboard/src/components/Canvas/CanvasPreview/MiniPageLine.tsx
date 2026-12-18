import React from 'react';
import type { CanvasPreviewLine } from './canvasPreviewLines';

const HEADING_CLASS: Record<1 | 2 | 3, string> = {
  1: 'text-[20px] leading-7 font-bold tracking-tight',
  2: 'text-[16px] leading-6 font-semibold',
  3: 'text-[14px] leading-6 font-semibold',
};

export const MiniPageLine: React.FC<{ line: CanvasPreviewLine; first: boolean }> = ({
  line,
  first,
}) => {
  const indent = line.depth > 0 ? { marginLeft: `${line.depth * 18}px` } : undefined;
  switch (line.kind) {
    case 'heading':
      return (
        <div
          style={indent}
          className={`${HEADING_CLASS[line.level ?? 3]} ${first ? '' : 'mt-3'} mb-1 break-words text-foreground`}
        >
          {line.text}
        </div>
      );
    case 'list':
      return (
        <div style={indent} className='flex min-w-0 gap-2 py-0.5'>
          <span className='w-3 shrink-0 text-center text-muted-foreground'>{line.marker}</span>
          <span className='min-w-0 break-words'>{line.text}</span>
        </div>
      );
    case 'quote':
      return (
        <div
          style={indent}
          className='my-1 break-words border-l-2 border-border pl-3 text-muted-foreground'
        >
          {line.text}
        </div>
      );
    case 'code':
      return (
        <pre
          style={indent}
          className='my-1.5 overflow-hidden whitespace-pre rounded-md bg-muted px-3 py-2 font-mono text-[11.5px] leading-[18px] text-foreground/80'
        >
          {line.text}
        </pre>
      );
    default:
      return (
        <p style={indent} className='my-0 break-words py-0.5'>
          {line.text}
        </p>
      );
  }
};

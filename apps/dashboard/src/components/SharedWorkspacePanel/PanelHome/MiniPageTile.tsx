import type { ReactElement } from 'react';
import type { CanvasPreviewLine } from '../../Canvas/CanvasPreview/canvasPreviewLines';
import { MiniPageLine } from '../../Canvas/CanvasPreview/MiniPageLine';

export function MiniPageTile({
  title,
  lines,
}: {
  title: string | null;
  lines: CanvasPreviewLine[];
}): ReactElement {
  return (
    <span className='absolute inset-0 overflow-hidden bg-background text-left [mask-image:linear-gradient(to_bottom,black_70%,transparent)]'>
      <span className='block w-[166.667%] origin-top-left scale-[0.6] px-6 pt-5 text-[13px] leading-[21px] text-foreground'>
        {title ? (
          <span className='mb-2 block truncate text-[18px] leading-7 font-semibold tracking-tight text-foreground'>
            {title}
          </span>
        ) : null}
        {lines.map((line, index) => (
          <MiniPageLine key={index} line={line} first={index === 0 && !title} />
        ))}
      </span>
    </span>
  );
}

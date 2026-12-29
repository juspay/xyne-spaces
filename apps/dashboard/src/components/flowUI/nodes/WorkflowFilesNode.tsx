import React, { useRef, useState } from 'react';
import { Paperclip } from 'lucide-react';
import { toast } from 'sonner';
import type { FlowComponent } from '@xyne/shared';
import type { Attachment } from '@xyne/workflow-sdk/common';
import { useFlow } from '../FlowContext';
import { FilePreviewModal } from '../../FileViewer/FileViewerModal';
import { Button } from '../../ui/Button/Button';
import { FilePill } from '../../ui/files';
import { useComposerDragDrop } from '../../xyne-desk/EmailComposer/useComposerDragDrop';
import { cn } from '../../../utils/classNames';

const fileUrl = ({ handle, name, mimeType }: Attachment): string =>
  `/workflows-v2/attachments?${new URLSearchParams({ ref: handle, name, mime: mimeType })}`;

interface WorkflowFilesProps {
  name: string;
  label?: string;
  required?: boolean;
  multiple?: boolean;
  accept?: string[];
}

interface WorkflowFilesNodeProps {
  node: FlowComponent;
  children?: React.ReactNode;
}

export const WorkflowFilesNode: React.FC<WorkflowFilesNodeProps> = ({ node }) => {
  const { name, label, required, multiple, accept } = node.props as unknown as WorkflowFilesProps;
  const { state, updateFieldValue, setComponentLoading } = useFlow();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<File[]>([]);
  const [previewed, setPreviewed] = useState<Attachment | null>(null);
  const busy = state.submitting || uploading.length > 0;
  const attached = [(state.values[name] as Attachment | Attachment[] | undefined) ?? []].flat();
  const error = state.errors[name];

  const setAttached = (files: Attachment[]) =>
    updateFieldValue(name, multiple ? files : files.at(-1));

  const uploadOne = async (file: File): Promise<Attachment[]> => {
    const { workflowClient } = await import('../../../lib/workflowClient');
    return (await workflowClient.uploads.create([file])).attachments;
  };

  const uploadSeparately = async (files: File[]): Promise<void> => {
    setUploading(files);
    setComponentLoading(node.id, true);
    const results = await Promise.allSettled(files.map(uploadOne));
    setAttached([
      ...attached,
      ...results.flatMap(result => (result.status === 'fulfilled' ? result.value : [])),
    ]);
    results.forEach((result, index) => {
      if (result.status === 'rejected') toast.error(`Could not upload ${files[index]?.name}`);
    });
    setUploading([]);
    setComponentLoading(node.id, false);
  };

  const { isDraggingFiles, dragHandlers } = useComposerDragDrop(files => {
    if (!busy) void uploadSeparately(multiple ? files : files.slice(0, 1));
  });

  const handleChange = ({ target }: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(target.files ?? []);
    target.value = '';
    void uploadSeparately(files);
  };

  return (
    <div {...dragHandlers} className='flex flex-col gap-1.5' style={node.style}>
      {label && (
        <span className='text-sm font-medium text-foreground leading-none'>
          {label}
          {required && <span className='text-destructive ml-0.5'>*</span>}
        </span>
      )}
      {attached.map(file => (
        <FilePill
          key={file.handle}
          fileName={file.name}
          mimeType={file.mimeType}
          {...(file.size !== undefined && { fileSize: file.size })}
          onClick={() => setPreviewed(file)}
          {...(!busy && {
            onRemove: () => setAttached(attached.filter(({ handle }) => handle !== file.handle)),
          })}
        />
      ))}
      {uploading.map((file, index) => (
        <FilePill key={index} fileName={file.name} mimeType={file.type} isUploading />
      ))}
      <input
        ref={inputRef}
        type='file'
        className='hidden'
        aria-label={label ?? name}
        multiple={multiple}
        accept={accept?.join(',')}
        onChange={handleChange}
      />
      <div
        className={cn(
          'flex flex-wrap items-center gap-2 rounded-md border border-dashed border-border p-2',
          isDraggingFiles && 'border-primary bg-accent',
        )}
      >
        <Button
          variant='outline'
          size='sm'
          disabled={busy}
          onClick={() => inputRef.current?.click()}
          data-track-category='flowUI'
          data-track-name='ATTACH_WORKFLOW_FILES'
        >
          <Paperclip className='size-4' />
          {multiple ? 'Attach files' : attached.length > 0 ? 'Replace file' : 'Attach a file'}
        </Button>
        <span className='text-xs text-muted-foreground'>
          {multiple ? 'or drop files here' : 'or drop a file here'}
        </span>
      </div>
      {previewed && (
        <FilePreviewModal
          isOpen
          onClose={() => setPreviewed(null)}
          fileName={previewed.name}
          fileUrl={fileUrl(previewed)}
          mimeType={previewed.mimeType}
          fileSize={previewed.size ?? 0}
        />
      )}
      {error && <p className='text-xs text-destructive'>{error}</p>}
    </div>
  );
};

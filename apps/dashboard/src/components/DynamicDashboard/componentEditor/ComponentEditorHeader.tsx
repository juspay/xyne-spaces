import { LayoutDashboard, Loader2, RefreshCw } from 'lucide-react';
import type { ReactElement } from 'react';
import { Button } from '@/components/ui/Button';

interface ComponentEditorHeaderProps {
  dashboardName: string;
  title: string;
  isPreviewing: boolean;
  isSaving: boolean;
  planIsValid: boolean;
  hasPreviewError: boolean;
  onRefresh: () => void;
  onCancel: () => void;
  onSave: () => void;
}

export const ComponentEditorHeader = ({
  dashboardName,
  title,
  isPreviewing,
  isSaving,
  planIsValid,
  hasPreviewError,
  onRefresh,
  onCancel,
  onSave,
}: ComponentEditorHeaderProps): ReactElement => (
  <div className='flex items-center justify-between gap-3 h-12 px-4 border-b border-xyne-gray-200 shrink-0'>
    <div className='flex items-center gap-2 min-w-0 text-[13px] leading-[18px]'>
      <LayoutDashboard size={14} className='text-xyne-gray-500 shrink-0' />
      <span className='font-medium text-xyne-gray-900 truncate'>{dashboardName}</span>
      <span className='text-xyne-gray-300'>/</span>
      <span className='font-medium text-xyne-gray-900 truncate'>{title.trim() || 'Untitled'}</span>
    </div>
    <div className='flex items-center gap-1.5'>
      <Button
        variant='outline'
        size='default'
        type='button'
        onClick={onRefresh}
        disabled={isPreviewing || !planIsValid}
        data-ph-capture-attribute-track-id='refresh_component_preview'
        className='text-[13px] inline-flex items-center gap-1.5'
        data-track-category='COMPONENT_EDITOR'
        data-track-name='Refresh_Preview_Click'
      >
        <RefreshCw
          size={14}
          className={`text-xyne-gray-600 ${isPreviewing ? 'animate-spin' : ''}`}
        />
        {isPreviewing ? 'Running…' : 'Refresh'}
      </Button>
      <Button
        variant='outline'
        size='default'
        type='button'
        onClick={onCancel}
        className='text-[13px] inline-flex items-center'
        data-track-category='COMPONENT_EDITOR'
        data-track-name='Cancel_Click'
      >
        Cancel
      </Button>
      <Button
        variant='default'
        size='default'
        type='button'
        onClick={onSave}
        disabled={isSaving || !planIsValid || hasPreviewError}
        data-ph-capture-attribute-track-id='save_component'
        className='text-[13px] inline-flex items-center'
        data-track-category='COMPONENT_EDITOR'
        data-track-name='Save_Click'
      >
        {isSaving ? <Loader2 size={14} className='mr-1.5 animate-spin size-3.5' /> : null}
        {isSaving ? 'Saving…' : 'Save'}
      </Button>
    </div>
  </div>
);

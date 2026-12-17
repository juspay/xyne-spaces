import { ArrowLeft, Plus, Trash2 } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { cn } from '../../../utils/classNames';

/**
 * Building blocks shared by the Attribution "Configure" screens
 * (Auto-classification, Tag generation) so they keep one layout:
 * back header → basic config → preview → list card with add/edit rows.
 */

interface ConfigBackButtonProps {
  label: string;
  onClick: () => void;
  trackName: string;
}

export const ConfigBackButton: React.FC<ConfigBackButtonProps> = ({
  label,
  onClick,
  trackName,
}) => (
  <button
    type='button'
    className='text-desk-label flex items-center gap-[6px]'
    onClick={onClick}
    data-track-category='DeskSettings'
    data-track-name={trackName}
  >
    <ArrowLeft size={16} />
    {label}
  </button>
);

export const ConfigErrorBanner: React.FC<{ children: ReactNode }> = ({ children }) => (
  <div
    role='alert'
    className='rounded-[10px] bg-destructive/10 px-3 py-2 text-[13px] font-medium leading-[120%] tracking-[-0.1px] text-destructive'
  >
    {children}
  </div>
);

export const ConfigSectionHeading: React.FC<{ title: string; description: ReactNode }> = ({
  title,
  description,
}) => (
  <div className='flex flex-col gap-[2px]'>
    <div className='text-desk-label'>{title}</div>
    <div className='text-desk-helper'>{description}</div>
  </div>
);

interface ConfigListCardProps {
  title: string;
  /** Shown (and the card dimmed) when the list can't be edited yet. */
  disabledHint?: string | null | undefined;
  addLabel: string;
  /** Omit to hide the add action (e.g. no permission or a form is already open). */
  onAdd?: (() => void) | undefined;
  addTrackName: string;
  children: ReactNode;
}

export const ConfigListCard: React.FC<ConfigListCardProps> = ({
  title,
  disabledHint,
  addLabel,
  onAdd,
  addTrackName,
  children,
}) => (
  <div
    className={cn(
      'border border-border rounded-[10px] pt-[12px] px-[8px] pb-[16px] space-y-4 bg-background',
      disabledHint && 'opacity-50 pointer-events-none select-none',
    )}
  >
    {disabledHint && <p className='text-xs text-muted-foreground px-[8px] mb-1'>{disabledHint}</p>}
    <div className='flex items-center justify-between px-[8px]'>
      <div className='text-desk-label'>{title}</div>
      {onAdd && (
        <button
          type='button'
          className='flex items-center gap-1 text-sm text-desk-accent'
          onClick={onAdd}
          data-track-category='DeskSettings'
          data-track-name={addTrackName}
        >
          <Plus size={14} />
          <span>{addLabel}</span>
        </button>
      )}
    </div>
    {children}
  </div>
);

interface ConfigRowActionsProps {
  onEdit: () => void;
  onDelete: () => void;
  editTitle: string;
  deleteLabel: string;
  editTrackName: string;
  deleteTrackName: string;
  deletePhTrackId?: string | undefined;
  disabled?: boolean | undefined;
}

/** Hover-revealed "Edit" + delete pair for a list row (row needs the `group` class). */
export const ConfigRowActions: React.FC<ConfigRowActionsProps> = ({
  onEdit,
  onDelete,
  editTitle,
  deleteLabel,
  editTrackName,
  deleteTrackName,
  deletePhTrackId,
  disabled,
}) => (
  <div className='flex items-center justify-end gap-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity'>
    <button
      type='button'
      onClick={onEdit}
      disabled={disabled}
      className='text-desk-label disabled:cursor-not-allowed disabled:opacity-50'
      title={editTitle}
      data-track-category='DeskSettings'
      data-track-name={editTrackName}
    >
      Edit
    </button>
    <button
      type='button'
      onClick={onDelete}
      disabled={disabled}
      className='text-red-500 hover:text-red-600 transition-colors disabled:cursor-not-allowed disabled:opacity-50'
      title={deleteLabel}
      aria-label={deleteLabel}
      data-track-category='DeskSettings'
      data-track-name={deleteTrackName}
      data-ph-capture-attribute-track-id={deletePhTrackId}
    >
      <Trash2 size={14} />
    </button>
  </div>
);

interface ConfigFormCardProps {
  title: string;
  children: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  confirmDisabled?: boolean | undefined;
  cancelDisabled?: boolean | undefined;
  cancelTrackName: string;
  confirmTrackName: string;
  confirmTrackMetadata?: string | undefined;
  confirmPhTrackId?: string | undefined;
  formRef?: Ref<HTMLDivElement> | undefined;
}

/** The muted "New …" / "Edit …" form box with right-aligned Cancel / confirm buttons. */
export const ConfigFormCard: React.FC<ConfigFormCardProps> = ({
  title,
  children,
  onCancel,
  onConfirm,
  confirmLabel,
  confirmDisabled,
  cancelDisabled,
  cancelTrackName,
  confirmTrackName,
  confirmTrackMetadata,
  confirmPhTrackId,
  formRef,
}) => (
  <div ref={formRef} className='rounded-[10px] p-4 space-y-4 bg-muted/50 dark:bg-muted/20'>
    <div className='text-sm font-bold text-foreground'>{title}</div>
    {children}
    <div className='flex items-center justify-end gap-2'>
      <button
        type='button'
        onClick={onCancel}
        disabled={cancelDisabled}
        className='px-[12px] py-[6px] text-sm font-medium text-foreground bg-background border border-border rounded-[10px] hover:bg-accent transition-colors disabled:cursor-not-allowed disabled:opacity-50'
        data-track-category='DeskSettings'
        data-track-name={cancelTrackName}
      >
        Cancel
      </button>
      <button
        type='button'
        onClick={onConfirm}
        disabled={confirmDisabled}
        className='rounded-[10px] bg-desk-accent px-[12px] py-[6px] text-sm font-medium text-white transition-colors hover:bg-desk-accent-hover disabled:cursor-not-allowed disabled:opacity-50'
        data-track-category='DeskSettings'
        data-track-name={confirmTrackName}
        data-track-metadata={confirmTrackMetadata}
        data-ph-capture-attribute-track-id={confirmPhTrackId}
      >
        {confirmLabel}
      </button>
    </div>
  </div>
);

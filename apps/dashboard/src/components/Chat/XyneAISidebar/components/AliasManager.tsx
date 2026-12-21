/* eslint-disable local-rules/require-tracking-on-click */
import { ReactElement, useState, useCallback } from 'react';
import { X, Trash2, Edit2, Ban } from 'lucide-react';
import type { ActivityAlias } from '../../../../hooks/useActivityAliases';
import { Button } from '@/components/ui/Button';

interface AliasManagerProps {
  isOpen: boolean;
  onClose: () => void;
  aliases: ActivityAlias[];
  onEdit: (alias: ActivityAlias) => void;
  onDelete: (id: string) => void;
}

export const AliasManager = ({
  isOpen,
  onClose,
  aliases,
  onEdit,
  onDelete,
}: AliasManagerProps): ReactElement | null => {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const handleDeleteClick = useCallback((id: string) => {
    setConfirmDeleteId(id);
  }, []);

  const handleConfirmDelete = useCallback(
    (id: string) => {
      onDelete(id);
      setConfirmDeleteId(null);
    },
    [onDelete],
  );

  const handleCancelDelete = useCallback(() => {
    setConfirmDeleteId(null);
  }, []);

  if (!isOpen) return null;

  return (
    <div className='fixed inset-0 z-50 flex items-center justify-center bg-black/50'>
      <div className='bg-popover rounded-lg shadow-lg w-fit min-w-4xl max-w-[90vw] mx-4 overflow-hidden flex flex-col max-h-[80vh]'>
        {/* Header */}
        <div className='flex items-center justify-between px-4 py-3 border-b border-border shrink-0'>
          <div>
            <h2 className='text-lg font-semibold text-foreground'>Activity Aliases</h2>
            <p className='text-sm text-muted-foreground mt-0.5'>
              Manage how activity events are displayed and filtered
            </p>
          </div>
          <Button
            variant='ghost'
            size='iconSm'
            aria-label='Close alias manager'
            onClick={onClose}
            data-track-category='XYNE_AI_SIDEBAR'
            data-track-name='CLOSE_ALIAS_MANAGER'
            className='size-6'
            type='button'
          >
            <X className='text-muted-foreground size-5' />
          </Button>
        </div>

        {/* Body */}
        <div className='flex-1 overflow-auto p-4'>
          {aliases.length === 0 ? (
            <div className='text-center py-12'>
              <h3 className='text-sm font-medium text-foreground'>No aliases yet</h3>
              <p className='text-sm text-muted-foreground mt-1 max-w-sm mx-auto'>
                Click the settings icon on any activity to create an alias or blacklist it.
              </p>
            </div>
          ) : (
            <div className='border border-border rounded-lg overflow-x-auto'>
              <table className='w-full min-w-max text-sm'>
                <thead className='bg-muted border-b border-border'>
                  <tr>
                    <th className='px-4 py-3 text-left font-medium text-muted-foreground'>
                      Key Name
                    </th>
                    <th className='px-4 py-3 text-left font-medium text-muted-foreground'>
                      → Alias Name
                    </th>
                    <th className='px-4 py-3 text-left font-medium text-muted-foreground'>
                      Key Category
                    </th>
                    <th className='px-4 py-3 text-left font-medium text-muted-foreground'>
                      → Alias Category
                    </th>
                    <th className='px-4 py-3 text-center font-medium text-muted-foreground'>
                      Status
                    </th>
                    <th className='px-4 py-3 text-right font-medium text-muted-foreground'>
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className='divide-y divide-border'>
                  {aliases.map(alias => (
                    <tr key={alias.id} className='hover:bg-muted'>
                      <td className='px-4 py-3 text-foreground font-mono text-xs'>
                        {alias.eventName}
                      </td>
                      <td className='px-4 py-3 text-muted-foreground'>
                        {alias.aliasEventName || '-'}
                      </td>
                      <td className='px-4 py-3 text-muted-foreground text-xs'>
                        {alias.eventCategory}
                      </td>
                      <td className='px-4 py-3 text-muted-foreground text-xs'>
                        {alias.aliasEventCategory || '-'}
                      </td>
                      <td className='px-4 py-3 text-center'>
                        {alias.isBlacklisted ? (
                          <span className='inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium bg-destructive/10 text-destructive'>
                            <Ban className='w-3 h-3' />
                            Blacklisted
                          </span>
                        ) : (
                          <span className='inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium text-status-success'>
                            Active
                          </span>
                        )}
                      </td>
                      <td className='px-4 py-3 text-right'>
                        <div className='flex items-center justify-end gap-2'>
                          <Button
                            variant='ghost'
                            size='iconSm'
                            onClick={() => onEdit(alias)}
                            data-track-category='XYNE_AI_SIDEBAR'
                            data-track-name='EDIT_ACTIVITY_ALIAS'
                            className='size-7'
                            title='Edit alias'
                            aria-label='Edit alias'
                            type='button'
                          >
                            <Edit2 className='size-4 w-4 h-4' />
                          </Button>
                          {confirmDeleteId === alias.id ? (
                            <div className='flex items-center gap-1'>
                              <Button
                                className='px-2 py-1 text-xs'
                                variant='destructive'
                                size='inline'
                                onClick={() => handleConfirmDelete(alias.id)}
                                data-ph-capture-attribute-track-id='confirm_delete_alias'
                                data-track-category='XYNE_AI_SIDEBAR'
                                data-track-name='CONFIRM_DELETE_ALIAS'
                                type='button'
                              >
                                Confirm
                              </Button>
                              <Button
                                className='px-2 py-1 text-xs'
                                variant='secondary'
                                size='inline'
                                onClick={handleCancelDelete}
                                data-track-category='XYNE_AI_SIDEBAR'
                                data-track-name='CANCEL_DELETE_ALIAS'
                                type='button'
                              >
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <Button
                              variant='ghost'
                              size='iconSm'
                              onClick={() => handleDeleteClick(alias.id)}
                              data-track-category='XYNE_AI_SIDEBAR'
                              data-track-name='START_DELETE_ALIAS'
                              className='size-7'
                              title='Delete alias'
                              aria-label='Delete alias'
                              type='button'
                            >
                              <Trash2 className='size-4 w-4 h-4' />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className='flex justify-end px-4 py-3 border-t border-border bg-muted shrink-0'>
          <Button
            variant='outline'
            onClick={onClose}
            data-track-category='XYNE_AI_SIDEBAR'
            data-track-name='CLOSE_ALIAS_MANAGER'
            type='button'
          >
            Close
          </Button>
        </div>
      </div>
    </div>
  );
};

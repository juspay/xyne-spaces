import type { ReactElement } from 'react';
import { TaskSheetDetail } from './TaskSheetDetail';
import { TaskSheetList } from './TaskSheetList';
import { useTaskSheet } from './useTaskSheet';

/**
 * Meet Bot's Task sheet: the actions I owe and the decisions taken in my calls. Two panes: the
 * actions, and where the selected one came from. Calls already live in the Meet Bot sidebar.
 */
export function TaskSheet(): ReactElement {
  const sheet = useTaskSheet();
  return (
    <div className='flex min-h-0 flex-1'>
      <TaskSheetList sheet={sheet} />
      {sheet.selected && <TaskSheetDetail action={sheet.selected} sheet={sheet} />}
    </div>
  );
}

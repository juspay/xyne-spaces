import { useEffect } from 'react';
import { useBeforeUnload, useBlocker } from 'react-router-dom';

/** Mounted only while an editable canvas has a blank title. */
export function CanvasTitleNavigationGuard({ onBlocked }: { onBlocked: () => void }): null {
  const blocker = useBlocker(true);

  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    blocker.reset();
    onBlocked();
  }, [blocker, onBlocked]);

  useBeforeUnload(event => {
    event.preventDefault();
    event.returnValue = '';
  });

  return null;
}

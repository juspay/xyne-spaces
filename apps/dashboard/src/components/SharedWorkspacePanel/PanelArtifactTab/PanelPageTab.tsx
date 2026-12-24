import { useCallback, useState, type ReactElement } from 'react';
import { Globe } from 'lucide-react';
import { AiBrowserItemView } from '../../AIScreen/Workspace/AiBrowserItemView';
import { PreviewMessage } from '../../FilePreview/chrome';
import type { WorkspaceItem } from '../../workspaceItems';

const openedPages = new Set<string>();

export function PanelPageTab({
  item,
  shown,
}: {
  item: WorkspaceItem;
  shown: boolean;
}): ReactElement {
  const [opened, setOpened] = useState(() => openedPages.has(item.id));
  const open = useCallback((): void => {
    openedPages.add(item.id);
    setOpened(true);
  }, [item.id]);
  if (opened) {
    return <AiBrowserItemView item={item} shown={shown} pageTools={false} />;
  }
  return (
    <div data-component='PanelPageGate' className='h-full min-h-0 bg-background'>
      <PreviewMessage
        icon={<Globe className='size-10 text-muted-foreground' />}
        title='Open this page?'
        body={item.url ?? ''}
        actions={[
          { label: 'Open page', onClick: open, primary: true, trackName: 'PanelPageOpened' },
        ]}
      />
    </div>
  );
}

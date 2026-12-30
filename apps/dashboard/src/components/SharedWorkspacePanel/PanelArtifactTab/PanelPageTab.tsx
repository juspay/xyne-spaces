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
  const address = item.url ?? '';
  const [openedAddress, setOpenedAddress] = useState<string | null>(() =>
    openedPages.has(address) ? address : null,
  );
  const open = useCallback((): void => {
    openedPages.add(address);
    setOpenedAddress(address);
  }, [address]);
  const opened = address !== '' && (openedAddress === address || openedPages.has(address));
  if (opened) {
    return <AiBrowserItemView item={item} shown={shown} />;
  }
  return (
    <div data-component='PanelPageGate' className='h-full min-h-0 bg-background'>
      <PreviewMessage
        icon={<Globe className='size-10 text-muted-foreground' />}
        title='Open this page?'
        body={address}
        actions={[
          { label: 'Open page', onClick: open, primary: true, trackName: 'PanelPageOpened' },
        ]}
      />
    </div>
  );
}

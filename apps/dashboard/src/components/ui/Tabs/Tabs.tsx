import { type ReactElement } from 'react';
import { TabsList, TabsTrigger, Tabs as UiTabs } from '@xyne/ui/components/tabs';

export interface TabItem {
  id: string;
  label: string;
}

interface TabsProps {
  items: readonly TabItem[];
  activeId: string;
  onSelect: (id: string) => void;
  trackCategory?: string;
  trackPrefix?: string;
  className?: string;
  idPrefix?: string;
}

/**
 * The dashboard's tab row, drawn by the @xyne/ui Tabs `default` variant (soft pill, 32px).
 * It keeps this component's data-driven API so callers don't change, and adds what is
 * dashboard-only: analytics attributes on each tab, and ids for callers that render their own
 * panel (`idPrefix`). Scrolling, keyboard support, the focus ring and the sliding highlight come
 * from @xyne/ui. Arrow keys select as they move, as before.
 */
export function Tabs({
  items,
  activeId,
  onSelect,
  trackCategory,
  trackPrefix,
  className,
  idPrefix,
}: TabsProps): ReactElement {
  return (
    <UiTabs
      value={activeId}
      onValueChange={value => onSelect(String(value))}
      {...(className ? { className } : {})}
    >
      <TabsList activateOnFocus>
        {items.map(tab => (
          <TabsTrigger
            key={tab.id}
            value={tab.id}
            className='flex-none'
            id={idPrefix ? `${idPrefix}-tab-${tab.id}` : undefined}
            aria-controls={idPrefix ? `${idPrefix}-panel-${tab.id}` : undefined}
            data-track-category={trackCategory}
            data-track-name={trackPrefix ? `${trackPrefix}: ${tab.label}` : undefined}
          >
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </UiTabs>
  );
}

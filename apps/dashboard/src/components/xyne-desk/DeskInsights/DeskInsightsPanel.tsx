import React, { ReactNode } from 'react';
import { BarchartDefault, FileText, GridDashboard01, SparkleAi02 } from '@xyne/icons';
import { SideSheet, type SideSheetProps } from '../../ui/SideSheet/SideSheet';
import { cn } from '../../../utils/classNames';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';

export type DeskInsightsSection = 'metrics' | 'topics' | 'report';

const SECTIONS = [
  {
    id: 'metrics',
    label: 'Metrics',
    description: 'Volume, response & SLAs',
    Icon: BarchartDefault,
  },
  {
    id: 'topics',
    label: 'Topics Explorer',
    description: 'What tickets are about',
    Icon: GridDashboard01,
  },
  { id: 'report', label: 'Desk Report', description: 'Generated desk summary', Icon: FileText },
] as const;

/** A desk insight panel's own side sheet, or just its content when embedded in the Insights panel. */
export const DeskInsightsShell = ({
  embedded,
  ...dialogProps
}: SideSheetProps & { embedded?: boolean | undefined }): React.ReactElement =>
  embedded ? (
    <>{dialogProps.children}</>
  ) : (
    // A bottom drawer on a phone, as these panels were under ui/Dialog.
    <SideSheet {...dialogProps} mobileVariant='drawer' claimKeyboard />
  );

export interface DeskInsightsPanelProps {
  onClose: () => void;
  activeSection: DeskInsightsSection;
  availableSections: readonly DeskInsightsSection[];
  onSectionChange: (section: DeskInsightsSection) => void;
  children: ReactNode;
}

/** Single "Insights" side panel: a section sidebar with the active panel's card beside it. */
export const DeskInsightsPanel = ({
  onClose,
  activeSection,
  availableSections,
  onSectionChange,
  children,
}: DeskInsightsPanelProps): React.ReactElement => (
  <SideSheet
    open
    mobileVariant='drawer'
    claimKeyboard
    onOpenChange={next => {
      if (!next) onClose();
    }}
    title='Insights'
    width='85vw'
    className='bg-transparent data-[swipe-direction=right]:rounded-l-[16px] data-[swipe-direction=right]:border-l-0'
  >
    <div className='flex h-full w-full'>
      {/* The active panel's card overlaps the sidebar's right edge (pr-5 / -ml-4). */}
      <nav
        aria-label='Insights'
        className='flex w-56 shrink-0 flex-col rounded-l-[16px] border border-r-0 border-desk-border bg-muted pr-5 shadow-2xl dark:border-border'
      >
        <div className='flex items-center gap-2 px-3.5 py-3'>
          <span className='flex h-6 w-6 items-center justify-center rounded-[8px] text-desk-accent'>
            <SparkleAi02 size={14} />
          </span>
          <span className='text-sm font-semibold text-foreground'>Insights</span>
        </div>
        <Tabs
          orientation='vertical'
          animatePanels={false}
          value={activeSection}
          onValueChange={value => onSectionChange(value as typeof activeSection)}
          className='px-1.5'
        >
          <TabsList variant='enclosed' aria-label='Insights sections' className='w-full'>
            {SECTIONS.filter(s => availableSections.includes(s.id)).map(
              ({ id, label, description, Icon }) => {
                const isActive = id === activeSection;
                return (
                  <TabsTrigger
                    key={id}
                    value={id}
                    className='gap-2 py-1.5 text-left group-data-[variant=enclosed]/tabs-list:h-auto'
                    data-track-category='Support'
                    data-track-name='SelectDeskInsightsSection'
                    data-track-metadata={JSON.stringify({ section: id })}
                  >
                    <span
                      className={cn(
                        'flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px]',
                        isActive
                          ? 'text-desk-accent'
                          : 'bg-background text-muted-foreground group-hover:text-foreground',
                      )}
                    >
                      <Icon size={14} />
                    </span>
                    <span className='min-w-0'>
                      <span className='block truncate text-[13px] font-medium text-foreground'>
                        {label}
                      </span>
                      <span className='block truncate text-[11px] text-muted-foreground'>
                        {description}
                      </span>
                    </span>
                  </TabsTrigger>
                );
              },
            )}
          </TabsList>
        </Tabs>
      </nav>
      <div className='relative -ml-4 min-w-0 flex-1'>{children}</div>
    </div>
  </SideSheet>
);

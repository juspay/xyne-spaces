import { memo, type ReactElement } from 'react';
import { Text, View } from 'react-native';

import { CALLS_FILTERS, type CallsFilter } from '../model/calls-list';
import { PillTabs } from './pill-tabs';

type EarlierHeaderProps = {
  filter: CallsFilter;
  onFilterChange: (filter: CallsFilter) => void;
};

/** "Earlier", with the filter over the calls below it. */
export const EarlierHeader = memo(function EarlierHeader({
  filter,
  onFilterChange,
}: EarlierHeaderProps): ReactElement {
  return (
    <View className='flex-row items-center gap-2 px-4 pb-1.5 pt-[18px]'>
      <Text
        accessibilityRole='header'
        className='flex-1 text-body-xs font-spaces-semibold uppercase tracking-wide text-spaces-muted'
      >
        Earlier
      </Text>
      <PillTabs
        options={CALLS_FILTERS}
        value={filter}
        onValueChange={onFilterChange}
        accessibilityLabel='Filter earlier calls'
      />
    </View>
  );
});

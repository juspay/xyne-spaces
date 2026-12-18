import type { ReactElement, ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { ChannelInfoGroup } from '../channel-info/channel-info-group';

export type MonthSection<T> = { key: string; label: string; items: T[] };

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * Items in runs by the month they're from, in the order given (newest first,
 * as the lists ask for them). A month this year is just its name; an older one
 * carries its year.
 */
export function groupByMonth<T>(
  items: readonly T[],
  timeOf: (item: T) => number,
  now = new Date(),
): MonthSection<T>[] {
  const sections: MonthSection<T>[] = [];
  for (const item of items) {
    const date = new Date(timeOf(item));
    const key = `${date.getFullYear()}-${date.getMonth()}`;
    let section = sections[sections.length - 1];
    if (section?.key !== key) {
      const month = MONTHS[date.getMonth()] ?? '';
      section = {
        key,
        label: date.getFullYear() === now.getFullYear() ? month : `${month} ${date.getFullYear()}`,
        items: [],
      };
      sections.push(section);
    }
    section.items.push(item);
  }
  return sections;
}

/** A list's items as cards by month, each under its month's name. */
export function MonthSections<T>({
  sections,
  dividerInset,
  renderItem,
}: {
  sections: readonly MonthSection<T>[];
  dividerInset: number;
  renderItem: (item: T) => ReactNode;
}): ReactElement {
  return (
    <View>
      {sections.map(section => (
        <View key={section.key}>
          <Text
            className='text-body-sm font-spaces-normal text-spaces-subtle'
            style={styles.header}
          >
            {section.label}
          </Text>
          <ChannelInfoGroup dividerInset={dividerInset} style={styles.card}>
            {section.items.map(renderItem)}
          </ChannelInfoGroup>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 },
  card: { marginTop: 0 },
});

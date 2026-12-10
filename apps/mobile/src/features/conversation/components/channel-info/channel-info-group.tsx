import { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';

import {
  CHANNEL_INFO_CARD_GAP,
  CHANNEL_INFO_CARD_RADIUS,
  CHANNEL_INFO_GROUP_GAP,
  CHANNEL_INFO_GROUP_TITLE_GAP,
  CHANNEL_INFO_GROUP_TITLE_INSET_X,
} from '../../constants/channel-info';

type ChannelInfoGroupProps = {
  /** A 14 heading over the card ("In your list"); without it the card sits 12 under what is above. */
  title?: string;
  /** The rows; falsy children (a row the user can't use) are skipped. */
  children: ReactNode;
  /** Hairlines between the rows: for rows of links, not for details read top to bottom. */
  dividers?: boolean;
  /** How far in from the card's left edge the hairlines start: where a row's text does. */
  dividerInset?: number;
  style?: StyleProp<ViewStyle>;
};

/** A white card of rows on the grey screen, titled or not. With no rows left, nothing. */
export function ChannelInfoGroup({
  title,
  children,
  dividers = true,
  dividerInset = 0,
  style,
}: ChannelInfoGroupProps): ReactElement | null {
  // The grouped colours have no classes: they are read as variables, as Settings does.
  // The grouped colours have no classes: they are read as variables, as Settings does.
  const surface = useCSSVariable(cssVar('grouped-surface')) as string;
  // A quiet line: the highlight tint, not the outline, which reads heavy between rows.
  const hairline = useCSSVariable(cssVar('highlight')) as string;
  const rows = Children.toArray(children).filter(isValidElement);
  if (rows.length === 0) return null;

  const card = (
    <View
      className='overflow-hidden'
      style={[styles.card, title ? styles.titledCard : null, { backgroundColor: surface }, style]}
    >
      {rows.map((row, index) => (
        <Fragment key={row.key}>
          {index === 0 || !dividers ? null : (
            <View
              style={[styles.divider, { marginLeft: dividerInset, backgroundColor: hairline }]}
            />
          )}
          {row}
        </Fragment>
      ))}
    </View>
  );
  if (!title) return card;
  return (
    <View style={styles.group}>
      <Text
        accessibilityRole='header'
        numberOfLines={1}
        className='text-[14px] font-medium leading-[18px] tracking-[-0.14px] text-spaces-muted'
        style={styles.title}
      >
        {title}
      </Text>
      {card}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: CHANNEL_INFO_CARD_GAP, borderRadius: CHANNEL_INFO_CARD_RADIUS },
  titledCard: { marginTop: CHANNEL_INFO_GROUP_TITLE_GAP },
  group: { paddingTop: CHANNEL_INFO_GROUP_GAP },
  title: { paddingHorizontal: CHANNEL_INFO_GROUP_TITLE_INSET_X },
  divider: { height: 1 },
});

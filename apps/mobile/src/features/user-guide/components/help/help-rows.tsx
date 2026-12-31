import { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ChevronRightGlyph } from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';

import { GuideGlyph } from '../../guide-glyphs';
import type { GuideIconKey, MobileGuide } from '../../types';
import {
  HELP_CARD_RADIUS,
  HELP_GROUP_GAP,
  HELP_GROUP_TITLE_GAP,
  HELP_GROUP_TITLE_INSET_X,
  HELP_ROW_CHEVRON_SIZE,
  HELP_ROW_GAP,
  HELP_ROW_ICON_SIZE,
  HELP_ROW_PADDING_X,
  HELP_ROW_PADDING_Y,
  HELP_ROW_TEXT_INSET,
} from './help-constants';

type HelpCardProps = {
  /** A heading over the card. */
  title?: string;
  children: ReactNode;
  /** Hairlines between the rows, from where their words start. */
  dividers?: boolean;
  dividerInset?: number;
};

/** A white card on the grey page, titled or not. */
export function HelpCard({
  title,
  children,
  dividers = true,
  dividerInset = HELP_ROW_TEXT_INSET,
}: HelpCardProps): ReactElement {
  const surface = useCSSVariable(cssVar('background')) as string;
  // The highlight tint: the outline reads heavy between rows.
  const hairline = useCSSVariable(cssVar('fill')) as string;
  const rows = Children.toArray(children).filter(isValidElement);

  return (
    <View style={styles.group}>
      {title ? (
        <Text
          accessibilityRole='header'
          numberOfLines={1}
          className='text-body-sm font-spaces-medium text-spaces-muted'
          style={styles.title}
        >
          {title}
        </Text>
      ) : null}
      <View className='overflow-hidden' style={[styles.card, { backgroundColor: surface }]}>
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
    </View>
  );
}

type HelpRowProps = {
  icon?: GuideIconKey;
  label: string;
  /** A muted line or two under the label. */
  description?: string;
  /** A short value before the chevron, like a count. */
  value?: string;
  onPress: () => void;
};

/** A row that opens something: icon, label, optional description, chevron. */
export function HelpRow({ icon, label, description, value, onPress }: HelpRowProps): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const subtle = useCSSVariable(cssVar('subtle')) as string;

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={value ? `${label}, ${value}` : label}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      className='flex-row items-center active:opacity-pressed'
      style={styles.row}
    >
      {icon ? <GuideGlyph name={icon} size={HELP_ROW_ICON_SIZE} color={foreground} /> : null}
      <View className='min-w-0 flex-1'>
        <Text className='text-h4 font-spaces-medium text-spaces-foreground' numberOfLines={2}>
          {label}
        </Text>
        {description ? (
          <Text
            className='mt-0.5 text-body-sm font-spaces-normal text-spaces-muted'
            numberOfLines={2}
          >
            {description}
          </Text>
        ) : null}
      </View>
      {value ? (
        <Text className='text-body-sm font-spaces-normal text-spaces-muted'>{value}</Text>
      ) : null}
      <ChevronRightGlyph size={HELP_ROW_CHEVRON_SIZE} color={subtle} />
    </Pressable>
  );
}

type GuideListProps = {
  title?: string;
  guides: readonly MobileGuide[];
  onOpen: (guide: MobileGuide) => void;
  /** The tagline under each title. Off where the titles alone say enough. */
  showTagline?: boolean;
  /** Each guide's icon. Off for lists of one topic, whose guides share it. */
  showIcon?: boolean;
};

/** A card of guides. */
export function GuideList({
  title,
  guides,
  onOpen,
  showTagline = true,
  showIcon = true,
}: GuideListProps): ReactElement {
  return (
    <HelpCard
      {...(title ? { title } : {})}
      dividerInset={showIcon ? HELP_ROW_TEXT_INSET : HELP_ROW_PADDING_X}
    >
      {guides.map(guide => (
        <HelpRow
          key={guide.id}
          {...(showIcon ? { icon: guide.icon } : {})}
          label={guide.title}
          {...(showTagline ? { description: guide.tagline } : {})}
          onPress={() => onOpen(guide)}
        />
      ))}
    </HelpCard>
  );
}

const styles = StyleSheet.create({
  group: { paddingTop: HELP_GROUP_GAP },
  title: { paddingHorizontal: HELP_GROUP_TITLE_INSET_X, marginBottom: HELP_GROUP_TITLE_GAP },
  card: { borderRadius: HELP_CARD_RADIUS },
  divider: { height: 1 },
  row: {
    paddingHorizontal: HELP_ROW_PADDING_X,
    paddingVertical: HELP_ROW_PADDING_Y,
    columnGap: HELP_ROW_GAP,
  },
});

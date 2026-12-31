import { memo, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { UserGuideTopicViewProps } from '../user-guide-topic-view';
import { HELP_TITLE_INSET_X } from './help-constants';
import { GuideList } from './help-rows';

/** One topic: its title and what it covers, then its guides. */
export const HelpTopicView = memo(function HelpTopicView({
  category,
  guides,
  onOpenGuide,
}: UserGuideTopicViewProps): ReactElement {
  if (!category) {
    return (
      <View className='items-center' style={styles.missing}>
        <Text className='text-center text-h3 font-spaces-semibold text-spaces-foreground'>
          This topic is not available
        </Text>
      </View>
    );
  }

  return (
    <>
      <View style={styles.heading}>
        <Text
          accessibilityRole='header'
          className='text-h2 font-spaces-semibold text-spaces-foreground'
        >
          {category.title}
        </Text>
        <Text className='mt-1 text-body-sm font-spaces-normal text-spaces-muted'>
          {category.description}
        </Text>
      </View>
      <GuideList guides={guides} onOpen={onOpenGuide} />
    </>
  );
});

const styles = StyleSheet.create({
  heading: { paddingTop: 8, paddingHorizontal: HELP_TITLE_INSET_X },
  missing: { paddingTop: 80, paddingHorizontal: 24 },
});

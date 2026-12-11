import type { ComponentType, ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { GlyphProps } from '@/src/ui/icons';

import { EmptyIllustration } from './empty-illustration';

type ListEmptyProps = {
  /** What the list holds, drawn on the illustration's card: a person, a file, a pin… */
  icon: ComponentType<GlyphProps>;
  title: string;
  body: string;
};

/** What a conversation's list shows with nothing in it: the illustration, a title and a line. */
export function ListEmpty({ icon, title, body }: ListEmptyProps): ReactElement {
  return (
    <View className='items-center px-8' style={styles.room}>
      <EmptyIllustration icon={icon} />
      <Text className='mt-5 text-center text-[17px] font-semibold text-spaces-foreground'>
        {title}
      </Text>
      <Text className='mt-1.5 text-center text-[14px] leading-5 text-spaces-muted'>{body}</Text>
    </View>
  );
}

// Well clear of the header, in the upper part of the screen.
const styles = StyleSheet.create({ room: { paddingTop: 48, paddingBottom: 24 } });

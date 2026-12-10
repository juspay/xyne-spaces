import type { LucideIcon } from 'lucide-react-native';
import type { ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';

type ListEmptyProps = {
  icon: LucideIcon;
  title: string;
  body: string;
};

/** What a conversation's list shows with nothing in it. */
export function ListEmpty({ icon, title, body }: ListEmptyProps): ReactElement {
  const Icon = icon;
  const subtle = useCSSVariable(cssVar('subtle')) as string;
  return (
    <View className='items-center px-8' style={styles.room}>
      <Icon size={40} color={subtle} strokeWidth={1.5} />
      <Text className='mt-3 text-center text-[15px] font-medium text-spaces-foreground'>
        {title}
      </Text>
      <Text className='mt-1 text-center text-[13px] text-spaces-subtle'>{body}</Text>
    </View>
  );
}

// Well clear of the header, in the upper part of the screen.
const styles = StyleSheet.create({ room: { paddingTop: 56, paddingBottom: 24 } });

import { useRouter } from 'expo-router';
import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * The redesigned search screen. Built a piece at a time behind `ui.search`;
 * for now only the way out.
 */
export function SearchScreen(): ReactElement {
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  return (
    <View className='flex-1 bg-spaces-background' style={{ paddingTop: top }}>
      <View className='h-[52px] flex-row items-center justify-end px-4'>
        <Pressable accessibilityRole='button' hitSlop={8} onPress={() => router.back()}>
          <Text className='text-[17px] text-spaces-foreground'>Cancel</Text>
        </Pressable>
      </View>
    </View>
  );
}

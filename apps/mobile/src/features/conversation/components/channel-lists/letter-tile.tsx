import { Image } from 'expo-image';
import type { LucideIcon } from 'lucide-react-native';
import type { ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, RADIUS, cssVar } from '@/src/design-system';

import { LIST_LINE_LEADING } from './list-line';

/** A row's picture when it has none of its own: its first letter on a grey tile, or a small icon. */
export function LetterTile({
  text,
  imageUri,
  recyclingKey,
  icon,
}: {
  text: string;
  /** Drawn in place of the letter, for rows of one kind (canvases, tickets). */
  icon?: LucideIcon;
  imageUri?: string | null;
  recyclingKey?: string;
}): ReactElement {
  const tile = useCSSVariable(cssVar('background-secondary')) as string;
  const subtle = useCSSVariable(cssVar('subtle')) as string;
  const Icon = icon;
  const letter = text.trim().charAt(0).toUpperCase() || '·';
  return (
    <View className='items-center justify-center' style={[styles.tile, { backgroundColor: tile }]}>
      {imageUri ? (
        <Image
          source={{ uri: imageUri }}
          style={styles.image}
          cachePolicy='memory-disk'
          recyclingKey={recyclingKey ?? null}
          contentFit='contain'
        />
      ) : Icon ? (
        <Icon size={ICON_SIZE.lg} color={subtle} strokeWidth={1.75} />
      ) : (
        <Text className='text-h1 font-spaces-normal text-spaces-subtle'>{letter}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: { width: LIST_LINE_LEADING, height: LIST_LINE_LEADING, borderRadius: RADIUS.lg },
  image: { width: 24, height: 24 },
});

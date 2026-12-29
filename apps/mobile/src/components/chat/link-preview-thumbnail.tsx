import { useReducer, type ReactElement } from 'react';
import { Pressable, View } from 'react-native';
import { Image } from 'expo-image';
import { Image as ImageIcon, Play } from 'lucide-react-native';

// Explicit pixel size (not %) lets expo-image downsample the full-res picture to this box
// instead of uploading a huge bitmap as a texture.
const THUMBNAIL_SIZE = { width: 64, height: 48 };

const tappedUris = new Set<string>();

/** A tap counts only for the member who made it, until they sign out or switch workspace. */
export const forgetTappedLinkPictures = (): void => tappedUris.clear();

type LinkPreviewThumbnailProps = {
  uri: string | null;
  isVideo: boolean;
  iconColor: string;
};

/**
 * A link preview's picture. It comes straight from the linked site, which then learns who read
 * the message and when, so it loads only after a tap.
 */
export function LinkPreviewThumbnail({
  uri,
  isVideo,
  iconColor,
}: LinkPreviewThumbnailProps): ReactElement {
  const [, redraw] = useReducer((count: number) => count + 1, 0);

  if (uri && !tappedUris.has(uri)) {
    return (
      <Pressable
        accessibilityRole='button'
        accessibilityLabel='Load picture'
        onPress={() => {
          tappedUris.add(uri);
          redraw();
        }}
        className='items-center justify-center'
        style={THUMBNAIL_SIZE}
      >
        <ImageIcon size={18} color={iconColor} strokeWidth={1.5} />
      </Pressable>
    );
  }

  return (
    <>
      {uri ? (
        <Image
          source={{ uri }}
          style={THUMBNAIL_SIZE}
          cachePolicy='memory-disk'
          contentFit='cover'
          recyclingKey={uri}
        />
      ) : null}
      {isVideo ? (
        <View className='absolute inset-0 items-center justify-center bg-black/10'>
          <View className='h-6 w-6 items-center justify-center rounded-full bg-black/60'>
            <Play size={11} color='#fff' fill='#fff' />
          </View>
        </View>
      ) : null}
    </>
  );
}

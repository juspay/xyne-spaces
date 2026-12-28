import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { ChevronDown } from 'lucide-react-native';

import { PhoneOffIcon } from '../CallControls/icons';
import { GlassIconButton } from '../GlassIconButton';
import { CallBackdrop } from '../CallBackdrop';
import { ParticipantAvatar } from '../ParticipantAvatar';
import { useParticipantPicture } from '../hooks/useParticipantPicture';
import { callColors, callLayout, callMotion } from '../callTheme';
import { haptics } from '@/src/utils/haptics';

interface CallConnectingViewProps {
  title: string;
  /** "Calling…", "Joining…", "Connecting…" */
  statusText: string;
  /** The person on the other end (1:1 calls), for the avatar and backdrop. */
  heroUserId: string | null;
  topInset: number;
  bottomInset: number;
  onBack: () => void;
  /** Ends the call before it has connected. Without it only Minimize is offered. */
  onCancel?: () => void;
  /** The call just ended: same backdrop, no spinner. */
  ended?: boolean;
}

/**
 * Shown from the moment a call starts until the room is live: the other person's avatar on the
 * same backdrop the call itself uses, so connecting flows into the call. It never claims anyone
 * is ringing — that only comes from the backend's ring status once you're in the call.
 */
export function CallConnectingView({
  title,
  statusText,
  heroUserId,
  topInset,
  bottomInset,
  onBack,
  onCancel,
  ended = false,
}: CallConnectingViewProps): React.ReactElement {
  const identity = heroUserId ?? title;
  const pictureUri = useParticipantPicture(heroUserId ?? '');

  return (
    <Animated.View
      style={StyleSheet.absoluteFill}
      entering={FadeIn.duration(callMotion.chromeMs)}
      exiting={FadeOut.duration(callMotion.fadeMs)}
    >
      <CallBackdrop tintIdentity={identity} pictureUri={pictureUri} />

      <View style={[styles.header, { paddingTop: topInset }]}>
        <View style={styles.backButton}>
          <GlassIconButton label='Minimize call' onPress={onBack}>
            <ChevronDown size={24} color={callColors.textPrimary} />
          </GlassIconButton>
        </View>
      </View>

      <View
        style={[
          styles.center,
          { paddingTop: topInset + callLayout.headerHeight, paddingBottom: bottomInset },
        ]}
      >
        <ParticipantAvatar identity={identity} name={title} pictureUri={pictureUri} size={132} />
        <Text style={styles.title} numberOfLines={2} maxFontSizeMultiplier={1.15}>
          {title}
        </Text>
        <Animated.Text
          key={statusText}
          entering={FadeIn.duration(callMotion.fadeMs)}
          style={styles.status}
          maxFontSizeMultiplier={1.15}
        >
          {statusText}
        </Animated.Text>
        {/* A spinner, not a ringing pulse: nobody has been reached yet (same as the dashboard). */}
        {ended ? null : (
          <ActivityIndicator size='small' color={callColors.textSecondary} style={styles.spinner} />
        )}
      </View>

      {/* Where the call's own End button will be, so leaving looks the same either side of connecting. */}
      {onCancel && !ended ? (
        <View
          pointerEvents='box-none'
          style={[
            styles.cancelRow,
            {
              bottom: bottomInset - callLayout.controlBarHeight,
              height: callLayout.controlBarHeight,
            },
          ]}
        >
          <Pressable
            accessibilityRole='button'
            accessibilityLabel='Cancel call'
            hitSlop={8}
            onPress={() => {
              void haptics.warning();
              onCancel();
            }}
            style={({ pressed }) => [
              styles.cancelButton,
              { backgroundColor: pressed ? callColors.dangerPressed : callColors.danger },
            ]}
          >
            <PhoneOffIcon size={24} color={callColors.textPrimary} />
          </Pressable>
        </View>
      ) : null}
    </Animated.View>
  );
}

const CANCEL_BUTTON_SIZE = 56;

const styles = StyleSheet.create({
  header: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 14,
    paddingBottom: 12,
    zIndex: 5,
  },
  backButton: {
    alignSelf: 'flex-start',
    marginTop: (callLayout.headerHeight - 40) / 2,
  },
  center: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  title: {
    color: callColors.textPrimary,
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.4,
    textAlign: 'center',
    marginTop: 36,
  },
  spinner: {
    marginTop: 16,
  },
  cancelRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelButton: {
    width: CANCEL_BUTTON_SIZE,
    height: CANCEL_BUTTON_SIZE,
    borderRadius: CANCEL_BUTTON_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  status: {
    color: callColors.textSecondary,
    fontSize: 16,
    fontWeight: '500',
    marginTop: 8,
  },
});

import React, { useEffect, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp, LinearTransition } from 'react-native-reanimated';

import { haptics } from '@/src/utils/haptics';
import { GlassPanel } from '../GlassPanel';
import { ParticipantAvatar } from '../ParticipantAvatar';
import { callColors } from '../callTheme';
import type { LobbyRequest } from './lobby.utils';

interface LobbyRequestCardProps {
  requests: LobbyRequest[];
  busyId: string | null;
  /** Distance from the top edge, so the card clears the header. */
  topOffset: number;
  onAdmit: (request: LobbyRequest) => void;
  onDecline: (request: LobbyRequest) => void;
  /** Opens People, where everyone waiting is listed. */
  onViewAll: () => void;
}

const AVATAR = 40;

/**
 * Someone is waiting to join: a card under the header that stays until they
 * are let in or turned away. One person gets Admit and Decline right here;
 * several are summed up, with View opening People to answer each.
 */
export function LobbyRequestCard({
  requests,
  busyId,
  topOffset,
  onAdmit,
  onDecline,
  onViewAll,
}: LobbyRequestCardProps): React.ReactElement | null {
  // A nudge each time someone new starts waiting, not for those already there.
  const seen = useRef(requests.length);
  useEffect(() => {
    if (requests.length > seen.current) void haptics.warning();
    seen.current = requests.length;
  }, [requests.length]);

  const first = requests[0];
  if (!first) return null;
  const single = requests.length === 1;
  const busy = busyId === first.participantId;

  return (
    <Animated.View
      entering={FadeInUp.duration(260)}
      exiting={FadeOutUp.duration(200)}
      layout={LinearTransition.duration(200)}
      style={[styles.wrap, { top: topOffset }]}
      pointerEvents='box-none'
    >
      <GlassPanel style={styles.card}>
        <View
          style={styles.who}
          accessible
          accessibilityLiveRegion='polite'
          accessibilityLabel={
            single
              ? `${first.name}${first.isGuest ? ', guest,' : ''} wants to join`
              : `${requests.length} people waiting to join`
          }
        >
          <ParticipantAvatar identity={first.userId} name={first.name} size={AVATAR} />
          <View style={styles.text}>
            <View style={styles.nameRow}>
              <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={1.15}>
                {single ? first.name : `${requests.length} people waiting`}
              </Text>
              {single && first.isGuest ? (
                <View style={styles.chip}>
                  <Text style={styles.chipText} maxFontSizeMultiplier={1.15}>
                    Guest
                  </Text>
                </View>
              ) : null}
            </View>
            <Text style={styles.detail} numberOfLines={1} maxFontSizeMultiplier={1.15}>
              {single ? 'wants to join' : waitingNames(requests)}
            </Text>
          </View>
        </View>

        <View style={styles.actions}>
          {single ? (
            <>
              <CardButton
                label='Decline'
                accessibilityLabel={`Decline ${first.name}`}
                disabled={busy}
                onPress={() => onDecline(first)}
              />
              <CardButton
                label='Admit'
                accessibilityLabel={`Admit ${first.name}`}
                primary
                disabled={busy}
                onPress={() => onAdmit(first)}
              />
            </>
          ) : (
            <CardButton label='View' primary onPress={onViewAll} />
          )}
        </View>
      </GlassPanel>
    </Animated.View>
  );
}

/** "Mei Cohen, Aria Khan and 2 more". */
function waitingNames(requests: LobbyRequest[]): string {
  const shown = requests.slice(0, 2).map(r => r.name);
  const rest = requests.length - shown.length;
  return rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(' and ');
}

function CardButton({
  label,
  accessibilityLabel,
  primary = false,
  disabled = false,
  onPress,
}: {
  label: string;
  accessibilityLabel?: string;
  primary?: boolean;
  disabled?: boolean;
  onPress: () => void;
}): React.ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary ? styles.primary : styles.secondary,
        (pressed || disabled) && styles.pressed,
      ]}
    >
      <Text
        style={primary ? styles.primaryText : styles.secondaryText}
        maxFontSizeMultiplier={1.15}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    padding: 14,
    borderRadius: 22,
    gap: 12,
  },
  who: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  text: {
    flex: 1,
    minWidth: 0,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  name: {
    flexShrink: 1,
    color: callColors.textPrimary,
    fontSize: 16,
    fontWeight: '700',
  },
  chip: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 8,
    backgroundColor: callColors.control,
  },
  chipText: {
    color: callColors.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  detail: {
    color: callColors.textMuted,
    fontSize: 14,
    marginTop: 2,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
  },
  button: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
    borderRadius: 22,
  },
  primary: {
    backgroundColor: callColors.active,
  },
  secondary: {
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  pressed: {
    opacity: 0.7,
  },
  primaryText: {
    color: callColors.onActive,
    fontSize: 15,
    fontWeight: '700',
  },
  secondaryText: {
    color: callColors.textPrimary,
    fontSize: 15,
    fontWeight: '600',
  },
});

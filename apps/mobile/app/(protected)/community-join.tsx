/**
 * Asks a user who is already signed in to another workspace whether to join a community, then joins.
 *
 * The signed-out path goes through `app/community.tsx` → `app/login.tsx`; this screen exists for the
 * case where a `/community/join?workspaceId=…` link is opened with a live session, which needs the
 * full workspace-switch teardown rather than a fresh sign-in.
 */

import { ReactElement, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useCSSVariable } from 'uniwind';

import { AuthButton } from '@/src/components/auth/auth-button';
import { useAuth } from '@/src/contexts/AuthContext';
import {
  flattenCommunityWorkspaces,
  listCommunityWorkspaces,
} from '@/src/services/CommunityServices';
import {
  clearPendingCommunityWorkspace,
  getPendingCommunityWorkspace,
} from '@/src/services/communityIntent';

const CommunityJoinScreen = (): ReactElement => {
  const router = useRouter();
  const { user, joinCommunityAndSwitch } = useAuth();
  const background = useCSSVariable('--color-background') as string;
  const primaryText = useCSSVariable('--color-auth-primary-text') as string;
  const secondaryText = useCSSVariable('--color-auth-secondary-text') as string;
  const errorColor = useCSSVariable('--color-auth-error') as string;
  const linkColor = useCSSVariable('--color-auth-link') as string;

  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isJoining, setIsJoining] = useState(false);
  const [pending] = useState(getPendingCommunityWorkspace);
  const pendingId = pending?.id;
  const isAlreadyHere = !pendingId || pendingId === user?.workspaceId;

  const { data: organizations, isPending: isNameLoading } = useQuery({
    queryKey: ['community', 'workspaces'],
    queryFn: listCommunityWorkspaces,
    enabled: !isAlreadyHere,
    retry: false,
  });
  const name = flattenCommunityWorkspaces(organizations ?? []).find(
    workspace => workspace.id === pendingId,
  )?.name;

  // The invite is used up once it is shown, or the root layout would open this screen again after
  // the user goes back.
  useEffect(clearPendingCommunityWorkspace, []);

  useEffect(() => {
    if (isAlreadyHere && !isJoining) router.replace('/(protected)');
  }, [isAlreadyHere, isJoining, router]);

  const join = (): void => {
    if (!pendingId || isJoining) return;
    setIsJoining(true);
    void (async () => {
      try {
        const outcome = await joinCommunityAndSwitch(pendingId);
        if (outcome.kind === 'joined') {
          router.replace('/(protected)');
          return;
        }
        setStatusMessage(
          outcome.request.status === 'REQUEST_REJECTED'
            ? 'A workspace admin rejected this access request.'
            : 'Your request has been submitted and will be reviewed by community owners.',
        );
      } catch (joinError: unknown) {
        setError(
          joinError instanceof Error && joinError.message
            ? joinError.message
            : 'Failed to join this community.',
        );
      }
    })();
  };

  const message = error ?? statusMessage;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: background }}>
      <View
        style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24 }}
      >
        {message ? (
          <>
            <Text
              style={{
                fontSize: 15,
                fontWeight: '600',
                color: error ? errorColor : primaryText,
                textAlign: 'center',
              }}
            >
              {error ? 'Unable to join community' : 'Request submitted'}
            </Text>
            <Text
              style={{ fontSize: 13, color: secondaryText, textAlign: 'center', lineHeight: 20 }}
            >
              {message}
            </Text>
            <Pressable
              onPress={() => router.replace('/(protected)')}
              style={{ paddingVertical: 8 }}
            >
              <Text style={{ fontSize: 13, fontWeight: '600', color: linkColor }}>
                Back to Xyne Spaces
              </Text>
            </Pressable>
          </>
        ) : isJoining ? (
          <>
            <ActivityIndicator />
            <Text style={{ fontSize: 14, color: secondaryText }}>Joining community...</Text>
          </>
        ) : isAlreadyHere || isNameLoading ? (
          <ActivityIndicator />
        ) : (
          <>
            <Text
              style={{ fontSize: 15, fontWeight: '600', color: primaryText, textAlign: 'center' }}
            >
              {name ? `Join ${name}?` : 'Join this community?'}
            </Text>
            <Text
              style={{ fontSize: 13, color: secondaryText, textAlign: 'center', lineHeight: 20 }}
            >
              You opened an invite link. Nothing is sent until you tap Join.
            </Text>
            <AuthButton label='Join' onPress={join} />
            <Pressable
              accessibilityRole='button'
              onPress={() => router.replace('/(protected)')}
              style={{ paddingVertical: 8 }}
            >
              <Text style={{ fontSize: 13, fontWeight: '600', color: linkColor }}>Not now</Text>
            </Pressable>
          </>
        )}
      </View>
    </SafeAreaView>
  );
};

export default CommunityJoinScreen;

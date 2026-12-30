/**
 * Community sign-in intent, persisted across the OAuth round trip.
 *
 * Mirrors the dashboard's three `localStorage` keys (see `PENDING_COMMUNITY_WORKSPACE_ID_KEY` and
 * friends in `apps/dashboard/src/machines/authMachine.ts`) so the mobile flow behaves identically:
 * the user picks a community *before* authenticating, and the join is completed once an identity
 * cookie exists.
 */

import { Alert, AppState } from 'react-native';

import { deleteKeys, getString, setString } from './localStorage';

const PENDING_COMMUNITY_WORKSPACE_ID_KEY = 'pending_community_workspace_id';
const PENDING_COMMUNITY_WORKSPACE_NAME_KEY = 'pending_community_workspace_name';
const PENDING_COMMUNITY_FROM_LINK_KEY = 'pending_community_from_link';
const ENTERPRISE_WORKSPACE_LOGIN_INTENT_KEY = 'enterprise_workspace_login_intent';

/** One-shot handoff of the joined workspace's landing channel to `(protected)/index.tsx`. */
const COMMUNITY_LANDING_CHANNEL_ID_KEY = 'community_landing_channel_id';

export interface PendingCommunityWorkspace {
  id: string;
  name: string | null;
  /** It came from an invite link, so the user did not choose it in the app. */
  isFromLink: boolean;
}

export function hasEnterpriseLoginIntent(): boolean {
  return getString(ENTERPRISE_WORKSPACE_LOGIN_INTENT_KEY) === 'true';
}

export function clearPendingCommunityWorkspace(): void {
  deleteKeys([
    PENDING_COMMUNITY_WORKSPACE_ID_KEY,
    PENDING_COMMUNITY_WORKSPACE_NAME_KEY,
    PENDING_COMMUNITY_FROM_LINK_KEY,
  ]);
}

/**
 * The pending community selection, or `null` when there is none.
 *
 * An explicit enterprise ("continue with work email") intent always wins and purges the pending
 * community selection, matching the `hasPendingCommunityWorkspace` guard in the dashboard's auth
 * machine.
 */
export function getPendingCommunityWorkspace(): PendingCommunityWorkspace | null {
  if (hasEnterpriseLoginIntent()) {
    clearPendingCommunityWorkspace();
    return null;
  }

  const id = getString(PENDING_COMMUNITY_WORKSPACE_ID_KEY);
  if (!id) {
    return null;
  }

  return {
    id,
    name: getString(PENDING_COMMUNITY_WORKSPACE_NAME_KEY),
    // Older versions did not note where it came from, so those are asked about too.
    isFromLink: getString(PENDING_COMMUNITY_FROM_LINK_KEY) !== 'false',
  };
}

/** Android loses an alert that is shown while the app is in the background. */
function waitUntilAppIsActive(): Promise<void> {
  if (AppState.currentState === 'active') {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      subscription.remove();
      resolve();
    });
  });
}

/**
 * The pending community the user agreed to join. One from an invite link is asked about first, and
 * dropped on "Not now".
 */
export async function confirmPendingCommunityWorkspace(): Promise<PendingCommunityWorkspace | null> {
  const pending = getPendingCommunityWorkspace();
  if (!pending?.isFromLink) {
    return pending;
  }

  await waitUntilAppIsActive();
  const isConfirmed = await new Promise<boolean>(resolve => {
    Alert.alert(
      pending.name ? `Join ${pending.name}?` : 'Join this community?',
      'You opened an invite link. Nothing is sent until you tap Join.',
      [
        { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Join', onPress: () => resolve(true) },
      ],
      { onDismiss: () => resolve(false) },
    );
  });
  if (getPendingCommunityWorkspace()?.id !== pending.id) {
    // Another invite was opened meanwhile; the answer was not about that one.
    return confirmPendingCommunityWorkspace();
  }
  if (!isConfirmed) {
    clearPendingCommunityWorkspace();
    return null;
  }
  setPendingCommunityWorkspace(pending.id, pending.name);
  return pending;
}

export function setPendingCommunityWorkspace(
  workspaceId: string,
  workspaceName?: string | null,
  isFromLink = false,
): void {
  setString(PENDING_COMMUNITY_WORKSPACE_ID_KEY, workspaceId);
  setString(PENDING_COMMUNITY_FROM_LINK_KEY, String(isFromLink));
  if (workspaceName) {
    setString(PENDING_COMMUNITY_WORKSPACE_NAME_KEY, workspaceName);
    return;
  }
  deleteKeys([PENDING_COMMUNITY_WORKSPACE_NAME_KEY]);
}

export function setEnterpriseLoginIntent(): void {
  setString(ENTERPRISE_WORKSPACE_LOGIN_INTENT_KEY, 'true');
  clearPendingCommunityWorkspace();
}

export function clearEnterpriseLoginIntent(): void {
  deleteKeys([ENTERPRISE_WORKSPACE_LOGIN_INTENT_KEY]);
}

export function setCommunityLandingChannelId(channelId: string): void {
  setString(COMMUNITY_LANDING_CHANNEL_ID_KEY, channelId);
}

/** Reads and clears the landing channel so the redirect only happens once after a join. */
export function consumeCommunityLandingChannelId(): string | null {
  const channelId = getString(COMMUNITY_LANDING_CHANNEL_ID_KEY);
  if (channelId) {
    deleteKeys([COMMUNITY_LANDING_CHANNEL_ID_KEY]);
  }
  return channelId;
}

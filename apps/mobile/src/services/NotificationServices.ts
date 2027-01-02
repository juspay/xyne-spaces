import { apiPost } from './apiClient';
import { buildAuthenticatedHeaders } from './authToken';

export type MobilePlatform = 'ios' | 'android' | 'unknown';

interface RegisterMobilePushTokenRequest {
  fcmToken: string;
  voipToken?: string;
  platform: MobilePlatform;
  deviceId?: string;
}

interface RegisterMobilePushTokenResponse {
  success: boolean;
}

interface UnregisterMobilePushTokenResponse {
  success: boolean;
}

export async function registerMobilePushToken(
  authToken: string,
  request: RegisterMobilePushTokenRequest,
): Promise<void> {
  const trimmedAuthToken = authToken.trim();
  if (!trimmedAuthToken) return;
  // Registration is session-bound. Do not resolve a newer global token after
  // this operation starts; that could register one account's device using a
  // different account's credential during logout/login replacement.
  const headers = { Authorization: `Bearer ${trimmedAuthToken}` };

  const body = {
    fcmToken: request.fcmToken,
    platform: request.platform,
    ...(request.deviceId ? { deviceId: request.deviceId } : {}),
    ...(request.voipToken ? { voipToken: request.voipToken } : {}),
  };

  await apiPost<RegisterMobilePushTokenResponse>('/notifications/mobile/register', body, {
    headers,
  });

  console.log('[NotificationServices] Token registered successfully');
}

/**
 * Stops pushes to this phone. The server knows the phone by the session and the `x-device-id`
 * header, and refuses a request with anything in its body.
 */
export async function unregisterMobilePushToken(authToken: string): Promise<void> {
  // Logout must use the current session directly. Resolving headers first can
  // trigger a refresh after the caller has already started ending the session.
  const headers = authToken.trim()
    ? { Authorization: `Bearer ${authToken}` }
    : await buildAuthenticatedHeaders();

  await apiPost<UnregisterMobilePushTokenResponse>(
    '/notifications/mobile/unregister',
    {},
    {
      headers,
    },
  );

  console.log('[NotificationServices] Token unregistered successfully');
}

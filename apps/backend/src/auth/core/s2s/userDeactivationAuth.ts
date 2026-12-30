import { createSecretHeaderAuth } from '@/auth/core/s2s/secretHeaderAuth';
import { config } from '@/config/env';

/**
 * Authenticates the user-deactivation endpoint only. Uses the standard
 * X-Internal-Service-Secret header, checked against USER_DEACTIVATION_SERVICE_SECRET.
 *
 * Deactivation revokes certificates, sessions and push tokens for an arbitrary
 * email, so it gets its own secret: no other internal caller should be able to
 * log users out.
 * @see createSecretHeaderAuth for the comparison and the unset-secret contract.
 */
export const userDeactivationAuth = createSecretHeaderAuth({
  header: 'x-internal-service-secret',
  expectedSecret: config.userDeactivationServiceSecret,
  failureLogKey: 'user_deactivation_auth_failed',
});

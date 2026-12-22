import { redisService } from '@/services/redisService';

interface LoginLimit {
  scope: 'email' | 'global';
  lockKey: string;
  attemptKey: string;
  maxFailedAttempts: number;
  windowSeconds: number;
  lockoutSeconds: number;
}

export interface LoginLockout {
  scope: LoginLimit['scope'];
  retryAfterSeconds: number;
}

// Per-email stops guessing one account; the global limit stops spraying a few passwords across every account.
const loginLimits = (normalizedEmail: string): LoginLimit[] => [
  {
    scope: 'email',
    lockKey: `emaillogin:lock:${normalizedEmail}`,
    attemptKey: `emaillogin:attempts:${normalizedEmail}`,
    maxFailedAttempts: 5,
    windowSeconds: 5 * 60,
    lockoutSeconds: 5 * 60,
  },
  {
    scope: 'global',
    lockKey: 'emaillogin:lock:global',
    attemptKey: 'emaillogin:attempts:global',
    maxFailedAttempts: 20,
    windowSeconds: 60 * 60,
    lockoutSeconds: 60 * 60,
  },
];

/**
 * Counts one email+password attempt, shared by every login that checks the org member's password.
 * With `lockout` set, refuse without checking the password. Otherwise call `fail` or `succeed`.
 * `perEmailOnly` skips the global limit: failures there lock out only that email.
 */
export async function startEmailLoginAttempt(normalizedEmail: string, { perEmailOnly = false } = {}): Promise<{
  lockout: LoginLockout | null;
  fail: () => Promise<LoginLockout | null>;
  succeed: () => Promise<void>;
}> {
  const redis = redisService.getClient();
  const [emailLimit, globalLimit] = loginLimits(normalizedEmail);
  const limits = perEmailOnly ? [emailLimit] : [emailLimit, globalLimit];
  let attempts: number[] = [];

  // Locks every limit that has reached its max; returns null when none has.
  const lockOutReached = async (atOrAbove: (attempts: number, max: number) => boolean): Promise<LoginLockout | null> => {
    const reached = limits.filter((limit, i) => atOrAbove(attempts[i], limit.maxFailedAttempts));
    if (reached.length === 0) return null;
    await Promise.all(reached.map(limit => redisService.set(limit.lockKey, '1', limit.lockoutSeconds)));
    return { scope: reached[0].scope, retryAfterSeconds: Math.max(...reached.map(limit => limit.lockoutSeconds)) };
  };

  const fail = () => lockOutReached((count, max) => count >= max);

  // Clears this email's state. The global counter only drops this attempt: one user's
  // success must not wipe failures others have racked up.
  const succeed = async (): Promise<void> => {
    await Promise.all([
      redisService.del(emailLimit.attemptKey),
      redisService.del(emailLimit.lockKey),
      perEmailOnly ? undefined : redis.decr(globalLimit.attemptKey),
    ]);
  };

  for (const limit of limits) {
    if (await redisService.get(limit.lockKey)) {
      const retryAfterSeconds = Math.max(await redis.ttl(limit.lockKey), 0);
      return { lockout: { scope: limit.scope, retryAfterSeconds }, fail, succeed };
    }
  }

  // Count the attempt before checking the password: INCR is atomic, so a burst of
  // concurrent guesses can't all pass the lock check above before the counter moves.
  // A successful login takes it back off.
  attempts = await Promise.all(
    limits.map(async limit => {
      const count = await redis.incr(limit.attemptKey);
      if (count === 1) {
        await redis.expire(limit.attemptKey, limit.windowSeconds);
      }
      return count;
    }),
  );

  return { lockout: await lockOutReached((count, max) => count > max), fail, succeed };
}

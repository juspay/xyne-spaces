/**
 * From `flags/registry` rather than the `flags` barrel: the barrel re-exports
 * the runtime, which reaches MMKV and React Native. Everything here is pure,
 * and keeping it that way is what lets it be tested without a device.
 */
import { FLAGS, FLAG_KEYS, type FlagKey } from '@/src/flags/registry';

/** A flag shown on the Beta screen, with its copy from the registry. */
export type BetaFlag = {
  key: FlagKey;
  label: string;
  description: string;
};

/**
 * Every flag this build knows, in registry order.
 *
 * The app is the only source: whether a flag is on lives in MMKV and is
 * changed from the Beta screen, with no remote eligibility check.
 */
export function betaFlags(keys: readonly FlagKey[] = FLAG_KEYS): BetaFlag[] {
  return keys.map(key => ({
    key,
    label: FLAGS[key].label,
    description: FLAGS[key].description,
  }));
}

/**
 * Flags the user has never set, either way.
 *
 * Drives the "new beta features" banner: it shows while at least one flag is
 * untouched, and goes away once the user has made a choice on each.
 */
export function untouchedBetaFlags(
  flags: readonly BetaFlag[],
  isTouched: (key: FlagKey) => boolean,
): BetaFlag[] {
  return flags.filter(flag => !isTouched(flag.key));
}

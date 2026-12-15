/**
 * Chat v3 vs v2 switch.
 *
 * Owner: Vinit Khandal
 * Expires: 2026-12-31
 *
 * A regular registry flag (`chat.v3`): CAC decides who sees the switch on
 * Settings → Beta, and the user's choice is stored by the flag runtime. Default
 * OFF for the safe rollout. See `src/flags/registry.ts`.
 *
 * The value is pinned for the process and re-read when the Beta screen applies
 * a change, so call `isChatV3Enabled()` once per screen mount (store in a ref).
 * Never inside `v3/` itself — call sites are the three chat-screen entry files
 * (design §3.2) plus `TicketDetailsScreen` (Phase 9a).
 */
import { useState } from 'react';

import { isFlagOn, useFlag } from '@/src/flags';

export const isChatV3Enabled = (): boolean => isFlagOn('chat.v3');

/** `isChatV3Enabled`, read once and pinned for the component's mount (a list screen's seam). */
export const useChatV3OnMount = (): boolean => useState(isChatV3Enabled)[0];

/**
 * For the always-mounted services that keep the store filled and drain the outbox. They must
 * follow a change made on the Beta screen; a render-time read would wait for an unrelated re-render.
 */
export const useChatV3Enabled = (): boolean => useFlag('chat.v3');

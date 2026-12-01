import { create } from 'zustand';
import {
  isDependenciesDisabledError,
  previewDependencyMove,
  type DependencyGatePreview,
} from '../../../services/clients/dependenciesApi';

/** A person's reason for passing a gate, remembered briefly so a multi-step move can reuse it. */
export interface DependencyOverride {
  reason: string;
}

const OVERRIDE_TTL_MS = 2 * 60_000;
const overrides = new Map<string, { override: DependencyOverride; expiresAt: number }>();
const overrideKey = (ticketId: string, stageName: string): string =>
  `${ticketId}\u0000${stageName}`;

export function rememberDependencyOverride(
  ticketId: string,
  stageName: string,
  override: DependencyOverride,
): void {
  overrides.set(overrideKey(ticketId, stageName), {
    override,
    expiresAt: Date.now() + OVERRIDE_TTL_MS,
  });
}

/**
 * The override the user just gave for moving this ticket to this stage, as a spreadable mutator
 * argument. Stage forms and approvals finish a move later and elsewhere than the drag or pick that
 * started it, so every stage-moving mutation spreads this in. Empty when there is none.
 */
export function dependencyOverrideArgs(
  ticketId: string,
  stageName: string | null | undefined,
): { dependencyOverride?: DependencyOverride } {
  if (!stageName) return {};
  const entry = overrides.get(overrideKey(ticketId, stageName));
  if (!entry) return {};
  if (entry.expiresAt < Date.now()) {
    overrides.delete(overrideKey(ticketId, stageName));
    return {};
  }
  return { dependencyOverride: entry.override };
}

export interface PendingGate {
  ticketId: string;
  stageName: string | undefined;
  statusV2: 'COMPLETED' | 'CANCELLED' | undefined;
  preview: DependencyGatePreview;
  resolve: (proceed: boolean) => void;
}

interface GateStore {
  pending: PendingGate | null;
  open: (gate: PendingGate) => void;
  close: () => void;
}

export const useDependencyGateStore = create<GateStore>(set => ({
  pending: null,
  open: pending => set({ pending }),
  close: () => set({ pending: null }),
}));

// Set the first time the server says dependencies are off, so later moves skip the round trip.
let knownDisabled = false;

export interface MoveRequest {
  ticketId: string;
  /** The stage being moved to. */
  stageName?: string;
  /** For a status-only completion or cancellation that names no stage. */
  statusV2?: 'COMPLETED' | 'CANCELLED';
}

/**
 * Asks whether a move is gated before making it, and walks the user through it when it is.
 * Resolves true when the move may go ahead (with any override remembered for the mutation to
 * send) and false when the user backed out or the gate is a hard one they cannot pass.
 *
 * Never blocks a move on its own failure: the server enforces the gate regardless, so if the
 * preview cannot be fetched the move is attempted and the server's answer stands.
 */
export async function confirmDependencyMove(request: MoveRequest): Promise<boolean> {
  if (knownDisabled) return true;
  // Already answered for this exact move a moment ago (a flow can reach two call sites): do not ask twice.
  const key = request.stageName ?? (request.statusV2 ? `status:${request.statusV2}` : undefined);
  if (key && dependencyOverrideArgs(request.ticketId, key).dependencyOverride) return true;
  let preview: DependencyGatePreview;
  try {
    preview = await previewDependencyMove(request);
  } catch (error) {
    if (isDependenciesDisabledError(error)) knownDisabled = true;
    return true;
  }
  if (!preview.gated) return true;
  return new Promise<boolean>(resolve => {
    // A second request while one dialog is open replaces it; the first caller is told "no".
    useDependencyGateStore.getState().pending?.resolve(false);
    useDependencyGateStore.getState().open({
      ticketId: request.ticketId,
      stageName: request.stageName,
      statusV2: request.statusV2,
      preview,
      resolve,
    });
  });
}

/** Test hook: forget that dependencies were found disabled. */
export function resetDependencyGateState(): void {
  knownDisabled = false;
  overrides.clear();
  useDependencyGateStore.getState().close();
}

/**
 * The override args for a `ticket.update`, whichever way it names the move: a stage, or a
 * status-only completion or cancellation. Empty for any other update.
 */
export function dependencyOverrideForUpdate(update: {
  id: string;
  stageName?: string | undefined;
  statusV2?: string | undefined;
}): { dependencyOverride?: DependencyOverride } {
  if (update.stageName) return dependencyOverrideArgs(update.id, update.stageName);
  if (update.statusV2 === 'COMPLETED' || update.statusV2 === 'CANCELLED') {
    return dependencyOverrideArgs(update.id, `status:${update.statusV2}`);
  }
  return {};
}

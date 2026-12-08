import { FormFieldType, ReenterMode, normalizeTextForHash, readFormEntityValue, type TypedFormEntityValueRow } from '@xyne/shared';
import { formEntityValueTextHash } from '@/utils/formEntityValueHash';

/**
 * Visit versioning + ETA reset/continue decision logic for NON_LINEAR stage transitions.
 *
 * Two orthogonal concerns are decided here, and they are kept DELIBERATELY INDEPENDENT:
 *
 *   1. VERSION (does a new visit version get created?)
 *      Data-driven: a new version (maxVersion + 1, new ETA row, new form values) is created
 *      ONLY when the submitted form values differ from the values stored at the current
 *      max version. If the form is unchanged the existing version is REUSED — no new row,
 *      no version bump. This is the "version + 1 only if form fields change" rule.
 *
 *   2. ETA CLOCK (does the timer restart or keep running?)
 *      Edge-config-driven via `StageTransition.onReenter ∈ { RESET, CONTINUE }`:
 *        - RESET  → rebase the clock: stageEnteredAt = now, stageEta = now + deadline.
 *        - CONTINUE → preserve the clock: leave stageEnteredAt + stageEta untouched, only
 *          clear stageLeftAt to reopen the visit.
 *      reset/continue therefore governs ONLY the timer, never the version — matching the
 *      intent that "reset and continue is for time (ETA)".
 *
 * Interaction matrix:
 *   • No prior visit (maxVersion === 0)        → version 1, NEW row, clock started fresh.
 *   • Revisit, form CHANGED                   → maxVersion + 1, NEW row, clock started
 *                                               fresh (a new visit is a new clock by
 *                                               definition; reset/continue is irrelevant).
 *   • Revisit, form UNCHANGED + RESET         → reuse maxVersion row, REBASE clock.
 *   • Revisit, form UNCHANGED + CONTINUE      → reuse maxVersion row, PRESERVE clock.
 *
 * The two paths that need it (the zql `nonLinear.transition` / approval mutator and the
 * Prisma `TicketStageTransitionService`) build the `submittedValues` / `latestValues`
 * maps from their own context and then call {@link decideVisitVersion} for the verdict.
 */

/** Normalized representation of a single field value for stable comparison. */
function canonicalizeFieldValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    // Order-insensitive comparison for multi-value fields: sort stringified elements.
    return value
      .map(v => canonicalizeFieldValue(v))
      .sort()
      .join('');
  }
  if (typeof value === 'object') {
    // Stable JSON with sorted keys so key order never affects equality.
    return JSON.stringify(sortKeys(value as Record<string, unknown>));
  }
  // Strings: trim so incidental whitespace never triggers a spurious new version.
  return typeof value === 'string' ? value.trim() : String(value);
}

/** Recursively sort object keys so JSON serialization is order-independent. */
function sortKeys(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) {
    const v = input[key];
    out[key] =
      v && typeof v === 'object' && !Array.isArray(v)
        ? sortKeys(v as Record<string, unknown>)
        : v;
  }
  return out;
}

/**
 * Compare two fieldName → value maps for equality using canonical normalization.
 *
 * A field absent from one side but present (and non-empty) on the other is a change.
 * A field absent from both, or empty on both, is equal. Only the SHAPE of the data
 * matters — not key order, array order, or incidental whitespace.
 */
export function formValuesEqual(
  submitted: Record<string, unknown>,
  latest: Record<string, unknown>,
): boolean {
  const allKeys = new Set([...Object.keys(submitted), ...Object.keys(latest)]);

  for (const key of allKeys) {
    if (canonicalizeFieldValue(submitted[key]) !== canonicalizeFieldValue(latest[key])) {
      return false;
    }
  }
  return true;
}

export interface VisitVersionInput {
  /** Highest existing visit version for (ticket, stage); 0 when no prior ETA exists. */
  maxVersion: number;
  /** The most recent ETA row at maxVersion (to reopen when reusing), or null. */
  existingEtaIdAtMaxVersion: string | null;
  /** This transition's submitted form values, as fieldName → value. */
  submittedValues: Record<string, unknown>;
  /** Form values stored at maxVersion (the prior visit's submission), as fieldName → value.
   *  Empty object when there is no prior visit. */
  latestValues: Record<string, unknown>;
  /** Edge-configured re-enter mode; NULL/RESET defaults to RESET. */
  reenterMode: ReenterMode | null | undefined;
}

export interface VisitVersionDecision {
  /** Authoritative visit version to stamp on the ETA row and form values. */
  newVersion: number;
  /** When reusing an existing row (form unchanged), the ETA row id to reopen; else null. */
  existingEtaId: string | null;
  /** True when a brand-new version is created (form changed, or first visit). */
  isNewVersion: boolean;
  /** True → rebase the ETA clock to now (restart timer). False → preserve the existing
   *  stageEnteredAt + stageEta on the reopened row (keep the timer running). */
  rebaseEta: boolean;
}

/**
 * Decide the visit version and ETA-clock action for a NON_LINEAR stage re/entry.
 *
 * Pure and side-effect free so it can be unit tested in isolation and shared by every
 * transition entry point (direct move, approval completion, automation/service move).
 */
export function decideVisitVersion(input: VisitVersionInput): VisitVersionDecision {
  const { maxVersion, existingEtaIdAtMaxVersion, submittedValues, latestValues, reenterMode } =
    input;

  // First visit: nothing to compare against. Always create version 1 with a fresh clock.
  if (maxVersion === 0) {
    return { newVersion: 1, existingEtaId: null, isNewVersion: true, rebaseEta: true };
  }

  // Revisit: bump the version ONLY when the submitted form actually changed vs the prior
  // visit. Identical data reuses the existing version/row — no version bloat.
  const changed = !formValuesEqual(submittedValues, latestValues);

  if (changed) {
    // A genuinely new visit: new ETA row, new version, clock starts fresh. reset/continue
    // does not apply because there is no existing clock to preserve or rebase.
    return {
      newVersion: maxVersion + 1,
      existingEtaId: null,
      isNewVersion: true,
      rebaseEta: true,
    };
  }

  // Unchanged form → reuse the existing version/row. reset/continue now controls the timer:
  //   RESET     → restart the clock on the reopened row.
  //   CONTINUE  → keep the existing clock running (only clear stageLeftAt).
  const isContinue = reenterMode === ReenterMode.CONTINUE;
  return {
    newVersion: maxVersion,
    existingEtaId: existingEtaIdAtMaxVersion,
    isNewVersion: false,
    rebaseEta: !isContinue,
  };
}

/**
 * Fold an array of stored form-value rows into a fieldName → value map for comparison.
 *
 * Callers that already hold rows keyed by fieldId pass a `fieldIdToName` map so the result
 * is keyed by fieldName (matching the shape of `submittedValues`, which the UI sends as
 * fieldName → value). Rows whose value is null/undefined are omitted — they carry no data
 * to compare and would otherwise turn "field left blank" into "field changed".
 * Text is unreadable in mutators, so a text row folds to its `textHash` (see hashSubmittedText).
 */
export function foldFormRowsToValues(
  rows: ReadonlyArray<
    Omit<TypedFormEntityValueRow, 'textValue'> & { fieldId: string; textHash?: string | null }
  >,
  fieldIdToName: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const value = row.textHash ?? readFormEntityValue({ ...row, textValue: null });
    if (value === null) continue;
    const name = fieldIdToName.get(row.fieldId);
    if (!name) continue;
    out[name] = value;
  }
  return out;
}

/** Submitted fieldName → value, with each STRING field's text as its hash, so it compares with foldFormRowsToValues. */
export function hashSubmittedText(
  submitted: Record<string, unknown>,
  fieldTypeByName: ReadonlyMap<string, string>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(submitted).map(([name, value]) => {
      if (fieldTypeByName.get(name) !== FormFieldType.STRING) return [name, value];
      const text: unknown = Array.isArray(value) ? value[0] : value;
      if (text === null || text === undefined) return [name, null];
      const normalized = normalizeTextForHash(String(text));
      return [name, normalized === '' ? null : formEntityValueTextHash(normalized)];
    }),
  );
}

type DraftableRow = { id: string; fieldId: string; version?: number | null; textHash?: string | null };

export type FormRowChanges = { deleteIds: string[]; moves: Array<{ id: string; version: number }> };

/** Each field's newest draft: the highest row above the last visit. Older ones are leftovers of earlier moves. */
export function newestDrafts<T extends DraftableRow>(rows: readonly T[], maxVersion: number): T[] {
  const newest = new Map<string, T>();
  for (const row of rows) {
    const version = row.version ?? 1;
    if (version <= maxVersion) continue;
    const current = newest.get(row.fieldId);
    if (!current || version > (current.version ?? 1)) newest.set(row.fieldId, row);
  }
  return [...newest.values()];
}

/**
 * Brings an approved submission's drafts to `newVersion`; each field's older drafts are removed.
 * When the last visit is reused, its identical row stays and the draft goes. Text is compared by
 * its hash, which ignores case, so there the draft replaces it. Apply deletes before moves.
 */
export function reconcileDrafts(
  rows: readonly DraftableRow[],
  decision: { maxVersion: number; newVersion: number },
): FormRowChanges {
  const { maxVersion, newVersion } = decision;
  const changes: FormRowChanges = { deleteIds: [], moves: [] };
  for (const draft of newestDrafts(rows, maxVersion)) {
    const others = rows.filter(row => row.fieldId === draft.fieldId && row.id !== draft.id);
    const occupant = others.find(row => (row.version ?? 1) === newVersion);
    // No visit to tell a leftover from a form saved before visits were recorded: leave both.
    if (maxVersion === 0 && occupant) continue;

    changes.deleteIds.push(...others.filter(row => (row.version ?? 1) > maxVersion).map(row => row.id));
    const visitRow = occupant && newVersion <= maxVersion ? occupant : undefined;
    if (visitRow && !draft.textHash) {
      changes.deleteIds.push(draft.id);
      changes.moves.push({ id: visitRow.id, version: newVersion });
      continue;
    }
    if (visitRow) changes.deleteIds.push(visitRow.id);
    if ((draft.version ?? 1) !== newVersion) changes.moves.push({ id: draft.id, version: newVersion });
  }
  return changes;
}

/**
 * A direct move that reuses the last visit: drafts holding the visit's own text in another case
 * replace its row, so the edit is kept and no draft is left above the visit. Other drafts stay.
 * Apply deletes before moves.
 */
export function keepCaseOnlyEdits(rows: readonly DraftableRow[], maxVersion: number): FormRowChanges {
  const changes: FormRowChanges = { deleteIds: [], moves: [] };
  for (const visitRow of rows) {
    if ((visitRow.version ?? 1) !== maxVersion || !visitRow.textHash) continue;
    const drafts = rows.filter(
      row =>
        row.fieldId === visitRow.fieldId &&
        (row.version ?? 1) > maxVersion &&
        row.textHash === visitRow.textHash,
    );
    const [draft] = newestDrafts(drafts, maxVersion);
    if (!draft) continue;
    changes.deleteIds.push(visitRow.id, ...drafts.filter(row => row.id !== draft.id).map(row => row.id));
    changes.moves.push({ id: draft.id, version: maxVersion });
  }
  return changes;
}

import type { DependencyFilterKind } from '../../../services/clients/dependenciesApi';

export const DEPENDENCY_FILTER_OPTIONS: ReadonlyArray<{
  value: DependencyFilterKind;
  label: string;
  hint: string;
}> = [
  { value: 'HAS_OPEN_BLOCKERS', label: 'Has open blockers', hint: 'Held up by unfinished work' },
  { value: 'BLOCKING_OTHERS', label: 'Blocking others', hint: 'Other tickets are waiting on it' },
  { value: 'WAITING_ON_ME', label: 'Waiting on me', hint: 'Held up by a ticket assigned to you' },
  { value: 'NEEDS_REVIEW', label: 'Needs review', hint: 'A blocker was cancelled or removed' },
];

export const dependencyFilterLabel = (kind: DependencyFilterKind): string =>
  DEPENDENCY_FILTER_OPTIONS.find(option => option.value === kind)?.label ?? kind;

/** The dependency filter as the ticket header sees it: state lives with the screen. */
export interface DependencyFilterControl {
  value: DependencyFilterKind | null;
  onChange: (value: DependencyFilterKind | null) => void;
  /** How many tickets match, once known. */
  matchCount: number | null;
  truncated: boolean;
}

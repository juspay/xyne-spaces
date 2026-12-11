import type { OrgConfig } from './org-config';

export interface ActiveOrg {
  config: OrgConfig;
  /**
   * The org this install belonged to before organizations could be chosen. It keeps the default
   * session, the unscoped data files and the original device identity label.
   */
  legacy: boolean;
}

let active: ActiveOrg | null = null;

/** The organization the app is working in; null until one is chosen. */
export function activeOrg(): ActiveOrg | null {
  return active;
}

export function setActiveOrg(next: ActiveOrg | null): void {
  active = next;
}

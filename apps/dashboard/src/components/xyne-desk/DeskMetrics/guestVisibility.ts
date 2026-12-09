// The same desk-wide number as the Avg Resolution KPI, just over time — so on desks saved
// before this chart existed it follows whatever that KPI is set to.
export const inheritedVisibilityKey = (key: string): string | undefined => {
  if (key === 'chart:resolutionTrend') return 'kpi:avgResolution';
  // Stage Movement is the Stage column's history.
  if (key === 'column:stageMoves') return 'column:stage';
  return undefined;
};

/** Whether guests see `key`: its own setting, else the one it inherits, else shown. */
export const isGuestVisible = (
  visibility: Record<string, boolean> | undefined,
  key: string,
): boolean => {
  if (visibility?.[key] !== undefined) return visibility[key] !== false;
  const inherited = inheritedVisibilityKey(key);
  return inherited ? visibility?.[inherited] !== false : true;
};

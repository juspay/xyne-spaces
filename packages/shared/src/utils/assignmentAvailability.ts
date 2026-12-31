export type AssignmentAvailability = "ONLINE" | "BREAK" | "OFFLINE";

// Offline has no end time. It is stored in assignmentUnavailableUntil as this date, so the
// existing pause column tells Break (a real end time) and Offline apart without a migration.
export const ASSIGNMENT_OFFLINE_UNTIL = Date.UTC(9999, 11, 31, 23, 59, 59);

export const isAssignmentOfflineUntil = (
  until: number | null | undefined,
): boolean => until != null && until >= ASSIGNMENT_OFFLINE_UNTIL;

export const getAssignmentAvailability = (
  until: number | null | undefined,
  now: number = Date.now(),
): AssignmentAvailability => {
  if (isAssignmentOfflineUntil(until)) return "OFFLINE";
  return until != null && until > now ? "BREAK" : "ONLINE";
};

// audit_log_changes.field of the entry written when a member goes Online, on Break or Offline.
// Its old and new values are these labels; the desk queue view reads them to split away time.
export const ASSIGNMENT_AVAILABILITY_AUDIT_FIELD = "availability";

export const ASSIGNMENT_AVAILABILITY_LABELS: Record<AssignmentAvailability, string> = {
  ONLINE: "Online",
  BREAK: "Break",
  OFFLINE: "Offline",
};

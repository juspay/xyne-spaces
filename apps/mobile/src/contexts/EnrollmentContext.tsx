import React, { createContext, useCallback, useContext, useState } from 'react';
import { skipsDeviceEnrollmentGate } from '../config';
import { getBoolean, setBoolean } from '../services/localStorage';

type EnrollmentContextType = {
  isEnrolled: boolean | null;
  setIsEnrolled: (value: boolean) => void;
  /** The user asked to enroll again from the login screen. Cleared once they are enrolled. */
  isReEnrolling: boolean;
  startReEnrollment: () => void;
  isEnrollmentLoading: boolean;
  setIsEnrollmentLoading: (value: boolean) => void;
};

const EnrollmentContext = createContext<EnrollmentContextType | null>(null);
const ENROLLMENT_CACHE_KEY = '@lotus_is_enrolled';

export function EnrollmentProvider({ children }: { children: React.ReactNode }) {
  const skipEnrollment = skipsDeviceEnrollmentGate();
  // Only a saved `true` is trusted; anything else is checked again at startup.
  const cachedEnrollment = getBoolean(ENROLLMENT_CACHE_KEY) || null;
  const [isEnrolled, setIsEnrolledState] = useState<boolean | null>(
    skipEnrollment ? true : cachedEnrollment,
  );
  const [isEnrollmentLoading, setIsEnrollmentLoading] = useState(
    !skipEnrollment && cachedEnrollment === null,
  );
  const [isReEnrolling, setIsReEnrolling] = useState(false);
  const setIsEnrolled = useCallback(
    (value: boolean): void => {
      if (!skipEnrollment) {
        setBoolean(ENROLLMENT_CACHE_KEY, value);
      }
      setIsEnrolledState(value);
      if (value) {
        setIsReEnrolling(false);
      }
    },
    [skipEnrollment],
  );
  // Leaves the stored certificate alone: the enrollment screen first retries it, and only
  // replaces it when the user starts a new enrollment.
  const startReEnrollment = useCallback((): void => {
    setIsReEnrolling(true);
    setIsEnrolled(false);
  }, [setIsEnrolled]);

  return (
    <EnrollmentContext.Provider
      value={{
        isEnrolled,
        setIsEnrolled,
        isReEnrolling,
        startReEnrollment,
        isEnrollmentLoading,
        setIsEnrollmentLoading,
      }}
    >
      {children}
    </EnrollmentContext.Provider>
  );
}

export function useEnrollment() {
  const ctx = useContext(EnrollmentContext);
  if (!ctx) throw new Error('useEnrollment must be used within EnrollmentProvider');
  return ctx;
}

import { AppState, type AppStateStatus } from 'react-native';

/**
 * `AppState.currentState`, typed as the status it always holds.
 *
 * React Native 0.88's strict types declare the field as `?string` (its Flow type), while the
 * native module only ever reports an `AppStateStatus`. Narrowing here keeps the read itself
 * unchanged at runtime.
 */
export function currentAppState(): AppStateStatus {
  return AppState.currentState as AppStateStatus;
}

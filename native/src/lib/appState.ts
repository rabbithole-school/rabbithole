import { AppState, type AppStateStatus } from "react-native";

const STATUSES: ReadonlySet<string> = new Set<AppStateStatus>([
  "active",
  "background",
  "inactive",
  "extension",
  "unknown",
]);

/**
 * AppState.currentState as an AppStateStatus. React Native 0.88 types the
 * property as `string | null | undefined`: it stays null when the native
 * AppState module isn't available. That case, and any value outside the
 * known statuses, reads as "unknown".
 */
export function currentAppState(): AppStateStatus {
  const state = AppState.currentState;
  return state != null && STATUSES.has(state) ? (state as AppStateStatus) : "unknown";
}

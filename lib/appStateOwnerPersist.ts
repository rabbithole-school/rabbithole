/**
 * Only a session's owner may write its app state: `appStates.updateSessionState`
 * refuses everyone else with `Forbidden`. A teacher watching a scholar's app
 * (`?remote=`, teacher drawers, Present) still reads the saved state through
 * the `getSessionState` query; the embedded app's own changes stay on screen
 * and are not saved. The caller's existing owner signal (`appAiEnabled`) picks
 * the writer, so a non-owner view never makes the call.
 */
export function ownerOnlyAppStatePersist<U>(
  isOwner: boolean,
  persist: (update: U) => Promise<unknown>,
): (update: U) => Promise<unknown> {
  return isOwner ? persist : async () => undefined;
}

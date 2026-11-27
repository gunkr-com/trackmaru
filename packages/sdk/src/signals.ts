// Privacy signal check (constants sdk.signals). Shared by the stub (before inserting the script) and core.

/** GPC === true, or DNT === '1' on navigator or window. Anything else (or a throwing getter) is off. */
export function signalOn(nav: { globalPrivacyControl?: unknown; doNotTrack?: unknown }, win: { doNotTrack?: unknown }): boolean {
  try {
    return nav.globalPrivacyControl === true || nav.doNotTrack === '1' || win.doNotTrack === '1';
  } catch {
    return false;
  }
}

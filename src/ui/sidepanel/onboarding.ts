// Onboarding completion flag — persisted the same way as TTS prefs (chrome.storage.local),
// so the 4-screen intro only shows once per install, not once per side-panel open.

export function loadOnboardingComplete(): Promise<boolean> {
  return new Promise((resolve) => {
    chrome.storage.local.get(['onboarding_complete'], (prefs) => {
      if (chrome.runtime.lastError) { resolve(false); return; }
      resolve((prefs as Record<string, unknown>).onboarding_complete === true);
    });
  });
}

export function saveOnboardingComplete(): void {
  chrome.storage.local.set({ onboarding_complete: true }, () => { /* ignore errors */ });
}

// Used by Settings' "Replay onboarding" control to re-show the 4-screen intro.
export function clearOnboardingComplete(): void {
  chrome.storage.local.set({ onboarding_complete: false }, () => { /* ignore errors */ });
}

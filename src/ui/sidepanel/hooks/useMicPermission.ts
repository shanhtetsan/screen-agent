import { useState, useEffect } from 'react';

export type PermState = 'granted' | 'denied' | 'prompt' | 'unknown';

// Reactive wrapper around the Permissions API for microphone access state.
// Returns 'unknown' when the Permissions API is unavailable (e.g. jsdom in tests).
export function useMicPermission(): PermState {
  const [perm, setPerm] = useState<PermState>('unknown');

  useEffect(() => {
    if (!navigator.permissions) return;
    navigator.permissions
      .query({ name: 'microphone' as PermissionName })
      .then((status) => {
        setPerm(status.state as PermState);
        status.addEventListener('change', () => setPerm(status.state as PermState));
      })
      .catch(() => setPerm('unknown'));
  }, []);

  return perm;
}

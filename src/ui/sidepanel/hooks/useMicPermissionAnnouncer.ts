import { useEffect, useRef } from 'react';
import { writePolite } from './useAnnounce';
import { useMicPermission, type PermState } from './useMicPermission';

// Extracted from the old Toolbar so mic-permission-change announcements keep
// firing no matter which screen is showing — same reasoning as
// useModelProgressAnnouncer. Announces only transitions, not the initial state.
export function useMicPermissionAnnouncer(): void {
  const micPerm = useMicPermission();
  const prevMicRef = useRef<PermState>('unknown');

  useEffect(() => {
    if (prevMicRef.current === 'unknown') {
      prevMicRef.current = micPerm;
      return;
    }
    if (micPerm === 'granted' && prevMicRef.current !== 'granted') {
      writePolite('Microphone access granted. Voice input is now available.');
    } else if (micPerm === 'denied' && prevMicRef.current !== 'denied') {
      writePolite('Microphone access denied. Voice input will not work.');
    }
    prevMicRef.current = micPerm;
  }, [micPerm]);
}

// "Reset for new participant" — researcher-only clean slate between study
// sessions. Wipes participant-generated data (quick actions, chat history,
// research log, in-progress form session). Leaves TTS rate/pitch, SR mode,
// and the onboarding-complete flag alone by default — those are reasonable
// to carry between participants — unless alsoResetOnboarding is requested.

import { clearAllQuickActions } from './quickActions';
import { clearAllTabHistory } from './hooks/useTabHistory';
import { clearSessionLog } from './researchLog';
import { clearOnboardingComplete } from './onboarding';
import { useStore } from './store';
import { writePolite } from './hooks/useAnnounce';
import * as tts from './tts';

export interface ResetOptions {
  alsoResetOnboarding?: boolean;
}

export async function resetForNewParticipant(options: ResetOptions = {}): Promise<void> {
  await clearAllQuickActions();
  await clearAllTabHistory();
  await clearSessionLog();

  const { srMode, setFormSession, setMessages } = useStore.getState();
  setFormSession(null);
  setMessages([]);

  if (options.alsoResetOnboarding) {
    clearOnboardingComplete();
  }

  const text = 'Reset complete. Ready for a new participant.';
  writePolite(text);
  if (!srMode) tts.speak(text);
}

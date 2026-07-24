import { create } from 'zustand';
import * as tts from '../tts';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'save-prompt' | 'guided-form-offer' | 'submit-confirm';
  text: string;
  // Only set when role === 'save-prompt' — carries what Chat.tsx needs to
  // render the Save/No thanks card and call quickActions.saveQuickAction().
  savePrompt?: { domain: string; phrase: string };
  // Only set when role === 'guided-form-offer' — the fields to walk through if
  // the user accepts, and the flat failure message to fall back to if declined.
  guidedFormOffer?: { fields: FormSessionField[]; fallbackMessage: string };
  // Only set when role === 'submit-confirm' — the best-effort submit-button
  // guess Chat.tsx offers for Yes/No confirmation before it is ever clicked.
  submitConfirm?: { candidateLabel: string };
  // Only set on an 'assistant' message when answerQuestion (qa.ts) grounded
  // its answer to exactly one retrieved segment — see qa.ts's AnswerResult
  // comment for exactly when this does and doesn't happen. Not present at
  // all otherwise. Consumed by readSourceCommand.ts's "read the source"
  // follow-up. This identifies which single segment was retrieved and handed
  // to the model as context for the answer — not a verified, generation-time
  // citation.
  source?: { headingText: string; segmentText: string };
}

// ── Guided form filling ──────────────────────────────────────────────────────

export interface FormSessionField {
  index: number;
  label: string;
  isPassword: boolean;
}

export interface FormSession {
  fields: FormSessionField[];
  // Index into `fields` for the field currently being collected. Once this
  // reaches fields.length, the session has moved into submit-confirmation.
  currentFieldIndex: number;
  // Best-effort submit-button guess found after the last field was filled.
  // undefined = not yet searched for one; null = searched and found none
  // (awaiting the user to name a target instead).
  submitCandidate?: { index: number; label: string } | null;
}

export type LoopStatusStore = 'idle' | 'observing' | 'thinking' | 'acting' | 'done';
export type ModelStatusStore = 'loading' | 'ready' | 'error';

// ── Agent Trace ────────────────────────────────────────────────────────────────

export interface TraceStep {
  id: string;
  label: string;       // "Clicked Grades", "Searched for …", etc.
  status: 'done' | 'error';
}

// ── Store ──────────────────────────────────────────────────────────────────────

interface StoreState {
  messages: ChatMessage[];
  loopStatus: LoopStatusStore;
  modelStatus: ModelStatusStore;
  modelProgress: number;  // 0–1
  // Whether the Header should show a numeric percent while loading. False for a
  // cached/fast reload (see useModelProgressAnnouncer's Part-5 logic) so repeat
  // opens don't re-announce/re-render percentages that don't mean anything for
  // a 1-2 second load. True for a genuine first-time download.
  modelLoadShowPercent: boolean;
  srMode: boolean;        // Screen reader companion mode — silences TTS, uses aria-live
  ttsRate: number;        // 0.5–2.5, mirrored from tts module
  isListening: boolean;   // mirrors useVoice()'s local state, for the Header's transient mic icon

  // Agent trace — populated during a ReAct loop run
  traceSteps: TraceStep[];
  currentPhase: string;   // 'Reading page…' | 'Thinking…' | 'Acting…' | ''

  // Guided form filling — non-null while a field-by-field session is active.
  // While set, useLoop.ts routes the user's next utterance as field input
  // rather than as a new task (see guidedForm.ts).
  formSession: FormSession | null;

  addMessage: (msg: Omit<ChatMessage, 'id'>) => void;
  setMessages: (messages: ChatMessage[]) => void;
  addSavePrompt: (domain: string, phrase: string) => void;
  resolveSavePrompt: (id: string, outcome: 'saved' | 'dismissed') => void;
  setFormSession: (session: FormSession | null) => void;
  resolveGuidedFormOffer: (id: string, outcome: 'accepted' | 'declined') => void;
  resolveSubmitConfirm: (id: string, outcome: 'yes' | 'no') => void;
  updateLoopStatus: (status: LoopStatusStore) => void;
  setModelStatus: (status: ModelStatusStore) => void;
  setModelProgress: (progress: number) => void;
  setModelLoadShowPercent: (show: boolean) => void;
  toggleSRMode: () => void;
  setTTSRate: (rate: number) => void;
  setListening: (isListening: boolean) => void;

  addTraceStep: (step: Omit<TraceStep, 'id'>) => void;
  clearTrace: () => void;
  setCurrentPhase: (phase: string) => void;
}

export const useStore = create<StoreState>((set, get) => ({
  messages: [],
  loopStatus: 'idle',
  modelStatus: 'loading',
  modelProgress: 0,
  modelLoadShowPercent: true,
  srMode: false,
  ttsRate: tts.getRate(),
  isListening: false,
  traceSteps: [],
  currentPhase: '',
  formSession: null,

  addMessage: (msg) =>
    set((state) => ({
      messages: [...state.messages, { ...msg, id: crypto.randomUUID() }],
    })),

  setMessages: (messages) => set({ messages }),

  addSavePrompt: (domain, phrase) =>
    set((state) => ({
      messages: [
        ...state.messages,
        {
          id: crypto.randomUUID(),
          role: 'save-prompt',
          text: `Save "${phrase}" as a quick action for this site?`,
          savePrompt: { domain, phrase },
        },
      ],
    })),

  resolveSavePrompt: (id, outcome) =>
    set((state) => ({
      messages:
        outcome === 'dismissed'
          ? state.messages.filter((m) => m.id !== id)
          : state.messages.map((m) =>
              m.id === id
                ? { id: m.id, role: 'assistant' as const, text: 'Saved as a quick action.' }
                : m,
            ),
    })),

  setFormSession: (formSession) => set({ formSession }),

  // Declined: the offer card becomes the flat failure message it would have
  // shown had guided filling never been suggested. Accepted: the card is
  // removed outright — the caller immediately adds a new assistant message
  // prompting for the first field, so nothing needs to persist here.
  resolveGuidedFormOffer: (id, outcome) =>
    set((state) => ({
      messages:
        outcome === 'declined'
          ? state.messages.map((m) =>
              m.id === id
                ? {
                    id: m.id,
                    role: 'assistant' as const,
                    text: m.guidedFormOffer?.fallbackMessage ?? "I couldn't complete that.",
                  }
                : m,
            )
          : state.messages.filter((m) => m.id !== id),
    })),

  // 'no' is the simplified v1: cancels the whole session (see guidedForm.ts).
  // 'yes' removes the card — the caller announces the actual click result
  // as a separate assistant message via the normal result path.
  resolveSubmitConfirm: (id, outcome) =>
    set((state) => ({
      formSession: outcome === 'no' ? null : state.formSession,
      messages:
        outcome === 'no'
          ? state.messages.map((m) =>
              m.id === id
                ? {
                    id: m.id,
                    role: 'assistant' as const,
                    text: 'Cancelled. You can restart guided filling if you want to make changes.',
                  }
                : m,
            )
          : state.messages.filter((m) => m.id !== id),
    })),

  updateLoopStatus: (loopStatus) => set({ loopStatus }),
  setModelStatus: (modelStatus) => set({ modelStatus }),
  setModelProgress: (modelProgress) => set({ modelProgress }),
  setModelLoadShowPercent: (modelLoadShowPercent) => set({ modelLoadShowPercent }),

  toggleSRMode: () => {
    const next = !get().srMode;
    tts.setEnabled(!next); // SR mode ON → TTS disabled; SR mode OFF → TTS enabled
    if (!next) {
      tts.announce('Screen Agent voice enabled.');
    }
    set({ srMode: next });
  },

  setTTSRate: (rate) => {
    tts.saveRate(rate);
    set({ ttsRate: rate });
  },

  setListening: (isListening) => set({ isListening }),

  addTraceStep: (step) =>
    set((state) => ({
      traceSteps: [...state.traceSteps, { ...step, id: crypto.randomUUID() }],
    })),

  clearTrace: () => set({ traceSteps: [], currentPhase: '' }),

  setCurrentPhase: (currentPhase) => set({ currentPhase }),
}));

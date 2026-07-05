import { create } from 'zustand';
import * as tts from '../tts';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'save-prompt';
  text: string;
  // Only set when role === 'save-prompt' — carries what Chat.tsx needs to
  // render the Save/No thanks card and call quickActions.saveQuickAction().
  savePrompt?: { domain: string; phrase: string };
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

  addMessage: (msg: Omit<ChatMessage, 'id'>) => void;
  setMessages: (messages: ChatMessage[]) => void;
  addSavePrompt: (domain: string, phrase: string) => void;
  resolveSavePrompt: (id: string, outcome: 'saved' | 'dismissed') => void;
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

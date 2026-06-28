import { create } from 'zustand';
import * as tts from '../tts';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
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
  srMode: boolean;        // Screen reader companion mode — silences TTS, uses aria-live
  ttsRate: number;        // 0.5–2.5, mirrored from tts module

  // Agent trace — populated during a ReAct loop run
  traceSteps: TraceStep[];
  currentPhase: string;   // 'Reading page…' | 'Thinking…' | 'Acting…' | ''

  addMessage: (msg: Omit<ChatMessage, 'id'>) => void;
  setMessages: (messages: ChatMessage[]) => void;
  updateLoopStatus: (status: LoopStatusStore) => void;
  setModelStatus: (status: ModelStatusStore) => void;
  setModelProgress: (progress: number) => void;
  toggleSRMode: () => void;
  setTTSRate: (rate: number) => void;

  addTraceStep: (step: Omit<TraceStep, 'id'>) => void;
  clearTrace: () => void;
  setCurrentPhase: (phase: string) => void;
}

export const useStore = create<StoreState>((set, get) => ({
  messages: [],
  loopStatus: 'idle',
  modelStatus: 'loading',
  modelProgress: 0,
  srMode: false,
  ttsRate: tts.getRate(),
  traceSteps: [],
  currentPhase: '',

  addMessage: (msg) =>
    set((state) => ({
      messages: [...state.messages, { ...msg, id: crypto.randomUUID() }],
    })),

  setMessages: (messages) => set({ messages }),

  updateLoopStatus: (loopStatus) => set({ loopStatus }),
  setModelStatus: (modelStatus) => set({ modelStatus }),
  setModelProgress: (modelProgress) => set({ modelProgress }),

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

  addTraceStep: (step) =>
    set((state) => ({
      traceSteps: [...state.traceSteps, { ...step, id: crypto.randomUUID() }],
    })),

  clearTrace: () => set({ traceSteps: [], currentPhase: '' }),

  setCurrentPhase: (currentPhase) => set({ currentPhase }),
}));

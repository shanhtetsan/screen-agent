import { create } from 'zustand';
import * as tts from '../tts';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

export type LoopStatusStore = 'idle' | 'observing' | 'thinking' | 'acting' | 'done';
export type ModelStatusStore = 'loading' | 'ready' | 'error';

interface StoreState {
  messages: ChatMessage[];
  loopStatus: LoopStatusStore;
  modelStatus: ModelStatusStore;
  modelProgress: number; // 0–1
  srMode: boolean;       // Screen reader companion mode — silences TTS, uses aria-live
  ttsRate: number;       // 0.5–2.5, mirrored from tts module

  addMessage: (msg: Omit<ChatMessage, 'id'>) => void;
  updateLoopStatus: (status: LoopStatusStore) => void;
  setModelStatus: (status: ModelStatusStore) => void;
  setModelProgress: (progress: number) => void;
  toggleSRMode: () => void;
  setTTSRate: (rate: number) => void;
}

export const useStore = create<StoreState>((set, get) => ({
  messages: [],
  loopStatus: 'idle',
  modelStatus: 'loading',
  modelProgress: 0,
  srMode: false,
  ttsRate: tts.getRate(),

  addMessage: (msg) =>
    set((state) => ({
      messages: [...state.messages, { ...msg, id: crypto.randomUUID() }],
    })),

  updateLoopStatus: (loopStatus) => set({ loopStatus }),
  setModelStatus: (modelStatus) => set({ modelStatus }),
  setModelProgress: (modelProgress) => set({ modelProgress }),

  toggleSRMode: () => {
    const next = !get().srMode;
    tts.setEnabled(!next); // SR mode ON → TTS disabled; SR mode OFF → TTS enabled
    if (!next) {
      // Announce mode change aloud when turning TTS back on (user needs to hear this)
      tts.announce('Screen Agent voice enabled.');
    }
    set({ srMode: next });
  },

  setTTSRate: (rate) => {
    tts.saveRate(rate);
    set({ ttsRate: rate });
  },
}));

import {
  CreateMLCEngine,
  type MLCEngine,
  type InitProgressReport,
  type ChatCompletionMessageParam,
} from '@mlc-ai/web-llm';
import { MODEL_ID } from '../shared/constants';

let engine: MLCEngine | null = null;
let isReady = false;

export async function initEngine(): Promise<void> {
  engine = await CreateMLCEngine(MODEL_ID, {
    initProgressCallback: (report: InitProgressReport) => {
      window.dispatchEvent(
        new CustomEvent('llm:progress', {
          detail: { progress: report.progress, text: report.text },
        }),
      );
    },
  });
  isReady = true;
}

export function isEngineReady(): boolean {
  return isReady;
}

const MAX_TOKENS_BY_PURPOSE = {
  action: 256,
  qa: 1024,
} as const;

export async function chatComplete(
  messages: Array<{ role: string; content: string }>,
  purpose: 'action' | 'qa' = 'qa',
  options?: { maxTokens?: number },
): Promise<string> {
  if (!isReady || !engine) throw new Error('Engine not initialized');

  const response = await engine.chat.completions.create({
    messages: messages as ChatCompletionMessageParam[],
    // An explicit maxTokens (e.g. from a user-requested length constraint like
    // "in 10 words") overrides the purpose-based default — the default budget
    // is a ceiling for normal answers, not a floor for short ones.
    max_tokens: options?.maxTokens ?? MAX_TOKENS_BY_PURPOSE[purpose],
    temperature: 0.1,
    repetition_penalty: 1.05,
  });

  return response.choices[0]?.message?.content ?? '';
}
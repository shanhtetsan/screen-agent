// Research session logging — opt-in, local-only, for the BLV user study.
// Same chrome.storage.local-backed, promise-based style as onboarding.ts/tts.ts.
//
// Hard privacy boundary: an entry can only ever carry tool/success/timestamp
// metadata, a researcher-typed task-boundary label, or system-generated error
// text — never the participant's literal utterance or task string. This is
// enforced structurally: SessionLogEntry has no field for arbitrary spoken
// text, so there is no path for it to reach storage or the exported JSON.

export interface SessionLogEntry {
  timestamp: number;
  type: 'session_start' | 'session_end' | 'task_boundary' | 'step' | 'confirmation';
  // 'step' entries:
  tool?: string;
  success?: boolean;
  errorMessage?: string; // system error text is fine — never participant speech
  // 'confirmation' entries:
  promptType?: 'guided_form_offer' | 'form_field_confirm' | 'submit_confirm' | 'quick_action_save';
  response?: 'yes' | 'no' | 'cancelled';
  // 'task_boundary' entries (researcher-entered label, not participant content):
  label?: string;
}

const ENABLED_KEY = 'research_logging_enabled';
const LOG_KEY = 'research_log';

export function isLoggingEnabled(): Promise<boolean> {
  return new Promise((resolve) => {
    chrome.storage.local.get([ENABLED_KEY], (result) => {
      if (chrome.runtime.lastError) { resolve(false); return; }
      resolve((result as Record<string, unknown>)[ENABLED_KEY] === true);
    });
  });
}

export function setLoggingEnabled(enabled: boolean): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [ENABLED_KEY]: enabled }, () => resolve());
  });
}

function loadLog(): Promise<SessionLogEntry[]> {
  return new Promise((resolve) => {
    chrome.storage.local.get([LOG_KEY], (result) => {
      if (chrome.runtime.lastError) { resolve([]); return; }
      resolve((result as Record<string, unknown>)[LOG_KEY] as SessionLogEntry[] ?? []);
    });
  });
}

function saveLog(entries: SessionLogEntry[]): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [LOG_KEY]: entries }, () => resolve());
  });
}

export async function logEntry(entry: Omit<SessionLogEntry, 'timestamp'>): Promise<void> {
  if (!(await isLoggingEnabled())) return;
  const log = await loadLog();
  log.push({ ...entry, timestamp: Date.now() });
  await saveLog(log);
}

// Researcher-entered label marking a boundary between tasks during a session
// (e.g. "Task 3: guided form") — never participant speech.
export async function markTaskBoundary(label: string): Promise<void> {
  await logEntry({ type: 'task_boundary', label });
}

export async function exportSessionLog(): Promise<string> {
  const log = await loadLog();
  return JSON.stringify(log, null, 2);
}

export async function clearSessionLog(): Promise<void> {
  await saveLog([]);
}

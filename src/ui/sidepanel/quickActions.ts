// Quick actions — per-domain saved phrases the user can re-run with one tap.
// Same style as onboarding.ts/tts.ts: chrome.storage.local-backed, promise-based.
//
// Storage shape: a single key ("quickActions") holding the full QuickAction[]
// array, rather than one chrome.storage.local key per domain. Chosen because
// listAllQuickActions() (used by the management screen) needs every action
// across every domain anyway, and the array is expected to stay small (tens,
// not thousands, of entries) — a single read/write is simpler than fanning
// out across per-domain keys.

export interface QuickAction {
  id: string;
  domain: string;
  phrase: string;
  createdAt: number;
  lastUsedAt: number;
}

const STORAGE_KEY = 'quickActions';

export function getDomain(url: string): string {
  return new URL(url).hostname;
}

function loadAll(): Promise<QuickAction[]> {
  return new Promise((resolve) => {
    chrome.storage.local.get([STORAGE_KEY], (result) => {
      if (chrome.runtime.lastError) { resolve([]); return; }
      resolve((result as Record<string, unknown>)[STORAGE_KEY] as QuickAction[] ?? []);
    });
  });
}

function saveAll(actions: QuickAction[]): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [STORAGE_KEY]: actions }, () => resolve());
  });
}

export async function getQuickActions(domain: string): Promise<QuickAction[]> {
  const all = await loadAll();
  return all
    .filter((a) => a.domain === domain)
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

// For the management screen — every saved action across every domain, grouped
// by the UI layer (this module stays domain-agnostic about presentation).
export async function listAllQuickActions(): Promise<QuickAction[]> {
  const all = await loadAll();
  return all.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

export async function saveQuickAction(domain: string, phrase: string): Promise<void> {
  const all = await loadAll();
  const now = Date.now();
  all.push({ id: crypto.randomUUID(), domain, phrase, createdAt: now, lastUsedAt: now });
  await saveAll(all);
}

export async function deleteQuickAction(id: string): Promise<void> {
  const all = await loadAll();
  await saveAll(all.filter((a) => a.id !== id));
}

export async function touchQuickAction(id: string): Promise<void> {
  const all = await loadAll();
  const idx = all.findIndex((a) => a.id === id);
  if (idx === -1) return;
  all[idx] = { ...all[idx], lastUsedAt: Date.now() };
  await saveAll(all);
}

// Researcher "reset for new participant" tool — wipes every saved action
// across every domain.
export async function clearAllQuickActions(): Promise<void> {
  await saveAll([]);
}

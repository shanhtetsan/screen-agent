// Destructive-label gate — safety check before clicking elements with dangerous labels.
//
// BLV users cannot easily undo accidental destructive actions (delete, sign out, etc.).
// Before the agent activates any element, this gate checks whether the element's label
// contains a destructive word. If it does AND the user's utterance did not explicitly
// name that word, the action is blocked and an honest message is returned.
//
// Allowed pass-through: if the user said "delete this file", the word "delete" is present
// in both the label AND the utterance — the intent is clear.

export const DESTRUCTIVE_LABELS = [
  'cancel',
  'close',
  'delete',
  'back',
  'dismiss',
  'discard',
  'remove',
  'sign out',
  'log out',
  'logout',
  'sign-out',
] as const;

function tokenize(text: string): string[] {
  return text.toLowerCase().split(/[\s\-_/.,()!?]+/).filter(Boolean);
}

// Returns the matched destructive word if found in the label, null otherwise.
export function findDestructiveWord(label: string): string | null {
  const lower = label.toLowerCase();
  const tokens = tokenize(lower);
  for (const word of DESTRUCTIVE_LABELS) {
    if (word.includes(' ')) {
      // Multi-word phrases: substring match
      if (lower.includes(word)) return word;
    } else {
      // Single words: token match (avoids false positives like "closet" matching "close")
      if (tokens.includes(word)) return word;
    }
  }
  return null;
}

// Returns true if the utterance explicitly contains the word (same matching rules as above).
export function utteranceNamesWord(utterance: string, word: string): boolean {
  const lower = utterance.toLowerCase();
  if (word.includes(' ')) return lower.includes(word);
  const tokens = tokenize(lower);
  return tokens.includes(word);
}

export interface GateResult {
  blocked: boolean;
  word?: string;
}

// Main gate: call before any click/activation of an element.
// Returns { blocked: false } when safe, { blocked: true, word } when blocked.
export function checkDestructiveGate(
  elementLabel: string,
  utterance: string,
): GateResult {
  const word = findDestructiveWord(elementLabel);
  if (!word) return { blocked: false };
  if (utteranceNamesWord(utterance, word)) return { blocked: false };
  return { blocked: true, word };
}

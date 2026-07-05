// Static data for the capability grid shown at the end of onboarding — no imports so
// it's directly testable, same pattern as emptyStateData.ts.

export interface Capability {
  readonly id: string;
  readonly icon: string; // decorative emoji glyph, rendered aria-hidden
  readonly name: string;
  readonly description: string;
}

export const CAPABILITIES: ReadonlyArray<Capability> = [
  { id: 'summarize', icon: '📄', name: 'Summarize', description: 'Get an overview of the page or a section' },
  { id: 'fill-forms', icon: '📝', name: 'Fill Forms', description: 'Complete fields by voice or text' },
  { id: 'navigate', icon: '🧭', name: 'Navigate', description: 'Jump to any section or heading' },
  { id: 'ask', icon: '❓', name: 'Ask', description: 'Ask questions about what is on the page' },
  { id: 'read-aloud', icon: '🔊', name: 'Read Aloud', description: 'Have any part of the page read to you' },
  { id: 'find', icon: '🔍', name: 'Find', description: 'Search for text and jump to it' },
] as const;

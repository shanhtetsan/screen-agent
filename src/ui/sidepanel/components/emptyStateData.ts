// Static data for the EmptyState welcome screen — no imports so it's directly testable.

export interface ExampleGroup {
  readonly group: string;
  readonly headingId: string;
  readonly commands: ReadonlyArray<string>;
}

// These groups describe Screen Agent's capabilities.
// The EmptyState component renders them as non-interactive category hints —
// NOT as clickable buttons — so a stray tap cannot cause an unintended action.
// The shape is preserved so unit tests that verify structure continue to pass.
export const EXAMPLE_GROUPS: ReadonlyArray<ExampleGroup> = [
  {
    group: 'Read the page',
    headingId: 'eg-read',
    commands: [
      'What is this page about?',
      'What are the main sections?',
    ],
  },
  {
    group: 'Navigate',
    headingId: 'eg-nav',
    commands: [
      'Go to a section by name',
    ],
  },
  {
    group: 'Take action',
    headingId: 'eg-act',
    commands: [
      'Click a button or link',
      'Search for something',
    ],
  },
];

export const KEYBOARD_HINT = 'Alt+Shift+Q to type · Alt+Shift+M to speak';

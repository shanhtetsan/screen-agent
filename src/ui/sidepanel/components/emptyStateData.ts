// Static data for the EmptyState welcome screen — no imports so it's directly testable.

export interface ExampleGroup {
  readonly group: string;
  readonly headingId: string;
  readonly commands: ReadonlyArray<string>;
}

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
      'Go to the history section',
    ],
  },
  {
    group: 'Take action',
    headingId: 'eg-act',
    commands: [
      'Click log in',
      'Search for wireless headphones',
    ],
  },
];

export const KEYBOARD_HINT = 'Press Alt+Shift+Q to speak anytime';

// Static data for the EmptyState welcome screen — no imports so it's directly testable.
//
// The old EXAMPLE_GROUPS capability-hint list (Read/Navigate/Act rows) was removed
// as part of the main-screen declutter: the Capabilities screen is now the single
// canonical "what can Screen Agent do" surface, reachable from the persistent menu.
// Repeating a shortened version of it on the chat screen was redundant screen-reader
// tab-stop clutter with no unique information. This does not reopen the earlier
// "keep these non-interactive" decision — that reasoning now lives in the
// Capabilities screen's own (still non-interactive) CapabilityGrid.

export const KEYBOARD_HINT = 'Alt+Shift+Q to type · Alt+Shift+M to speak';

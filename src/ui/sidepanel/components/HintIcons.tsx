import React from 'react';

// Shared SVG props for all three hint icons.
// Tabler-outline style: stroke-based, no fill, 24×24 viewBox, round caps/joins.
const BASE = {
  viewBox: '0 0 24 24',
  width: 18,
  height: 18,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: '1.75',
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
  focusable: false as const,
};

// ti-book-2: closed book with spine pocket and a text line.
export function IconBook(): React.ReactElement {
  return (
    <svg {...BASE}>
      {/* Cover + pages */}
      <path d="M19 4v16H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12z" />
      {/* Bottom fold shows the page thickness */}
      <path d="M19 16H7a2 2 0 0 0-2 2" />
      {/* Horizontal text line inside */}
      <path d="M9 8h6" />
    </svg>
  );
}

// ti-compass: circle with a filled diamond needle (NE↔SW orientation).
export function IconCompass(): React.ReactElement {
  return (
    <svg {...BASE}>
      <circle cx="12" cy="12" r="9" />
      {/* Diamond needle — filled to contrast against the circle */}
      <path
        d="M16.24 7.76l-2.12 6.36-6.36 2.12 2.12-6.36z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}

// ti-pointer / cursor: classic arrow cursor shape (filled) indicating a click action.
// Drawn as a filled path: tip top-left, arrow body, tail with notch.
export function IconClick(): React.ReactElement {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18}
         fill="currentColor" aria-hidden="true" focusable="false">
      {/*
        Points:
          (5,3)  tip
          (5,17) bottom of left edge
          (9,13) inner notch
          (12,21) tail bottom
          (14,20) tail bottom-right
          (10.5,13) inner tail top
          (16,13) arrow body right edge
          Z back to tip via right slant of arrowhead
      */}
      <path d="M5 3L5 17L9 13L12 21L14 20L10.5 13L16 13Z" />
    </svg>
  );
}

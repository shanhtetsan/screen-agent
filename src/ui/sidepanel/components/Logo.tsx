import React from 'react';

interface Props {
  size?: number;
  className?: string;
}

// Accessibility figure logo: rounded-square blue background with white icon.
// Same design as the manifest PNGs (generated from src/assets/logo.svg).
// Inline so no network round-trip; aria-hidden when adjacent text carries the name.
export default function Logo({ size = 24, className = '' }: Props): React.ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="64" height="64" rx="12" fill="#185FA5" />
      <circle cx="32" cy="20" r="3.6" fill="white" />
      <path
        d="M20 27h24 M32 25v13 M32 38l-6 9 M32 38l6 9"
        fill="none"
        stroke="white"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

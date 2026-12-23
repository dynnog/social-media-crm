import type { Platform } from '@social-crm/core';
import type { ReactNode } from 'react';

const COLORS: Record<Platform, string> = {
  instagram: 'text-instagram',
  facebook: 'text-facebook',
  threads: 'text-ink',
  x: 'text-ink',
  youtube: 'text-ink',
  twitch: 'text-ink',
  linkedin: 'text-ink',
};

const GLYPHS: Record<Platform, ReactNode> = {
  instagram: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <path d="M16.8 7.2h.01" />
    </>
  ),
  facebook: <path d="M16 3.5h-2a4 4 0 0 0-4 4v13M6.5 11.5h8" />,
  threads: (
    <>
      <circle cx="12" cy="12" r="3.8" />
      <path d="M15.8 8.2v5.3a2.4 2.4 0 0 0 4.7 0V12a8.5 8.5 0 1 0-3.6 7" />
    </>
  ),
  x: <path d="m4.5 4 15 16M19 4 5 20" />,
  youtube: <path d="M3.5 6.5h17v11h-17zM10.5 9.5l4 2.5-4 2.5z" />,
  twitch: <path d="M5 4h14.5v10L15 18.5h-3.5L9 21v-2.5H5zM11 8.5v4M15.5 8.5v4" />,
  linkedin: <path d="M5 10v9M5 5.5h.01M10.5 19v-9M10.5 14a4 4 0 0 1 8 0v5" />,
};

/** Decorative: always place it next to the platform's name or label its parent. */
export function PlatformIcon({ platform }: { platform: Platform }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`size-4 shrink-0 ${COLORS[platform]}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {GLYPHS[platform]}
    </svg>
  );
}

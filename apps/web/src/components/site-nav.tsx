'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { DesktopBar } from './desktop-bar';

const PAGES = [
  { href: '/', label: 'Feed' },
  { href: '/contacts', label: 'Contacts' },
  { href: '/briefings', label: 'Briefings' },
  { href: '/settings', label: 'Settings' },
] as const;

export function SiteNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="border-b border-line bg-surface">
      <ul className="mx-auto flex max-w-2xl gap-6 px-4">
        {PAGES.map(({ href, label }) => (
          <li key={href}>
            <Link
              href={href}
              aria-current={pathname === href ? 'page' : undefined}
              className={`-mb-px flex min-h-11 items-center border-b-2 text-sm font-semibold ${
                pathname === href
                  ? 'border-accent text-ink'
                  : 'border-transparent text-muted hover:text-ink'
              }`}
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
      <DesktopBar />
    </nav>
  );
}

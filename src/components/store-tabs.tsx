'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cx } from './ui';

const TABS = [
  { href: '', label: 'Overview' },
  { href: '/versions', label: 'Versions' },
  { href: '/settings', label: 'Settings' },
  { href: '/environment', label: 'Environment' },
];

export function StoreTabs({ storeId }: { storeId: string }) {
  const pathname = usePathname();
  const base = `/stores/${storeId}`;
  return (
    <nav
      className="mt-5 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-zinc-200"
      aria-label="Store sections"
    >
      {TABS.map((tab) => {
        const href = `${base}${tab.href}`;
        const active = pathname === href;
        return (
          <Link
            key={tab.label}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={cx(
              '-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors',
              active
                ? 'border-indigo-600 text-indigo-700'
                : 'border-transparent text-zinc-500 hover:text-zinc-900',
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

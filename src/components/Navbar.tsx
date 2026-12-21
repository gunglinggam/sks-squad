'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LeafIcon } from './Icons';

const NAV_ITEMS = [
  { href: '/', label: 'Beranda' },
  { href: '/warga', label: 'Portal Warga' },
  { href: '/admin', label: 'Dasbor BUMDes' },
];

export function Navbar() {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/90 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm">
            <LeafIcon className="h-5 w-5" />
          </span>
          <div className="leading-tight">
            <p className="text-sm font-bold tracking-tight text-slate-900">
              Sirkula<span className="text-emerald-600">Pay</span>
            </p>
            <p className="text-[11px] text-slate-500">Bank Sampah AI • BUMDes</p>
          </div>
        </Link>

        <nav className="flex items-center gap-1 rounded-xl bg-slate-100 p-1">
          {NAV_ITEMS.map((item) => {
            const active =
              item.href === '/'
                ? pathname === '/'
                : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition sm:text-sm ${
                  active
                    ? 'bg-white text-emerald-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
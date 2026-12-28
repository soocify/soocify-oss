'use client';

import React from 'react';
import Link from 'next/link';
import ThemeToggle from '@/components/ThemeToggle';

/**
 * The plain shell the signed-out pages share (login owns its own copy, which
 * carries the sign-in flow). Keeps forgot-password and reset-password looking
 * like the rest of the sign-in flow without duplicating the chrome twice more.
 */
export default function AuthCard({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="relative flex min-h-screen items-center justify-center bg-canvas p-4">
      <div className="absolute left-4 top-4 z-10">
        <Link href="/" className="flex items-center gap-2 no-underline">
          <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-lg font-bold text-white">
            S
          </span>
          <span className="hidden text-base font-semibold tracking-tight text-text sm:block">Soocify</span>
        </Link>
      </div>

      <div className="absolute right-4 top-4 z-10">
        <ThemeToggle />
      </div>

      <main className="w-full max-w-[420px]">
        <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm sm:p-8">
          <h1 className="mb-1.5 text-2xl font-semibold tracking-tight text-text">{title}</h1>
          {subtitle && <p className="mb-6 text-sm text-text-muted">{subtitle}</p>}
          {children}
        </div>
      </main>
    </div>
  );
}

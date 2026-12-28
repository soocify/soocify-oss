'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Menu as MenuIcon,
  Close as CloseIcon,
} from '@/components/icons';
import ThemeToggle from '@/components/ThemeToggle';
import { isAuthenticated } from '@/services/auth';

const navItems = [
  { name: 'Docs', href: '/docs' },
  { name: 'API', href: '/api' },
];

export default function Header() {
  // Whether this browser has a session, so the header can offer the app instead of a
  // sign-up. Read in an effect rather than during render: this page is server-rendered,
  // and reading storage while rendering makes the first client paint disagree with it.
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    setSignedIn(isAuthenticated());
  }, []);

  const router = useRouter();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Was MUI's useScrollTrigger. A scroll listener says the same thing and
  // carries no theme dependency; the header only needs "have we left the top".
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const handleToggleMobileMenu = () => {
    setMobileMenuOpen(!mobileMenuOpen);
  };

  const handleNavClick = (href: string) => {
    if (href.startsWith('#')) {
      const element = document.querySelector(href);
      if (element) {
        element.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } else {
      router.push(href);
    }
  };

  // Over the hero the header is transparent with white text; once scrolled it
  // becomes a solid bar. Both states are stated here rather than per element.
  const onHero = !scrolled;

  return (
    <>
      <header
        className={`fixed inset-x-0 top-0 z-50 border-b transition-colors duration-200 ${
          scrolled
            ? 'border-border bg-surface/95 text-text shadow-sm backdrop-blur-md backdrop-saturate-150'
            : 'border-transparent bg-transparent text-white'
        }`}
      >
        <div className="mx-auto flex w-full max-w-6xl items-center gap-3 px-4 py-3">
          <button
            type="button"
            onClick={() => router.push('/')}
            className="flex-1 text-left text-xl font-bold"
          >
            Soocify
          </button>

          {/* Desktop navigation. Hidden on small screens by CSS rather than by a
              media-query hook, so the first server render matches the client. */}
          <nav className="hidden items-center gap-6 md:flex">
            {navItems.map((item) => (
              <button
                key={item.name}
                type="button"
                onClick={() => handleNavClick(item.href)}
                className="font-medium hover:opacity-80"
              >
                {item.name}
              </button>
            ))}
          </nav>

          <div className="hidden items-center gap-3 md:flex">
            <ThemeToggle />
            {/* Somebody already signed in has no use for "Sign in" and "Get
                started" — the one thing they want from this page is the way back
                into the app. */}
            {signedIn ? (
              <button
                type="button"
                onClick={() => router.push('/dashboard')}
                className={`rounded-lg px-4 py-2 font-medium transition-colors ${
                  onHero ? 'bg-white text-brand hover:bg-white/90' : 'bg-brand text-white hover:bg-brand-hover'
                }`}
              >
                Go to dashboard
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => router.push('/login')}
                  className="px-3 py-2 font-medium hover:opacity-80"
                >
                  Sign in
                </button>
                <button
                  type="button"
                  onClick={() => router.push('/register')}
                  className={`rounded-lg px-4 py-2 font-medium transition-colors ${
                    onHero ? 'bg-white text-brand hover:bg-white/90' : 'bg-brand text-white hover:bg-brand-hover'
                  }`}
                >
                  Get started
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            aria-label="Open menu"
            onClick={handleToggleMobileMenu}
            className="md:hidden"
          >
            <MenuIcon />
          </button>
        </div>
      </header>

      {/* Mobile menu */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex justify-end md:hidden">
          <button
            type="button"
            aria-label="Close menu"
            className="absolute inset-0 bg-black/40"
            onClick={handleToggleMobileMenu}
          />
          <aside className="relative flex h-full w-[280px] flex-col bg-surface p-4 text-text shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-lg font-bold">Menu</p>
              <button type="button" aria-label="Close menu" onClick={handleToggleMobileMenu}>
                <CloseIcon />
              </button>
            </div>

            <nav className="flex flex-col">
              {navItems.map((item) => (
                <button
                  key={item.name}
                  type="button"
                  onClick={() => {
                    handleNavClick(item.href);
                    handleToggleMobileMenu();
                  }}
                  className="rounded-lg px-3 py-2 text-left hover:bg-surface-muted"
                >
                  {item.name}
                </button>
              ))}
            </nav>

            <div className="mt-8 px-2">
              <div className="mb-6 flex justify-center">
                <ThemeToggle />
              </div>
              {signedIn ? (
                <button
                  type="button"
                  onClick={() => {
                    router.push('/dashboard');
                    handleToggleMobileMenu();
                  }}
                  className="w-full rounded-lg bg-brand px-4 py-2 font-medium text-white"
                >
                  Go to dashboard
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      router.push('/login');
                      handleToggleMobileMenu();
                    }}
                    className="mb-3 w-full rounded-lg border border-border px-4 py-2 font-medium"
                  >
                    Sign in
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      router.push('/register');
                      handleToggleMobileMenu();
                    }}
                    className="w-full rounded-lg bg-brand px-4 py-2 font-medium text-white"
                  >
                    Get started
                  </button>
                </>
              )}
            </div>
          </aside>
        </div>
      )}
    </>
  );
}

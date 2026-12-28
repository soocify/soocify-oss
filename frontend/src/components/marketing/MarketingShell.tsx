'use client';

import React from 'react';
import Header from '@/components/layout/Header';
import Footer from '@/components/layout/Footer';

interface MarketingShellProps {
  title: string;
  intro?: string;
  /** Optional line above the title — a category, a date, a reading time. */
  eyebrow?: string;
  /** Buttons or chips sitting under the intro. */
  actions?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * The frame every public page outside the landing page uses: the same gradient
 * band as the hero (so the transparent header still reads), then the page body
 * on the app background, then the footer.
 */
export default function MarketingShell({
  title,
  intro,
  eyebrow,
  actions,
  children,
}: MarketingShellProps) {
  return (
    <div>
      <Header />

      <div className="relative overflow-hidden bg-[#F0682A] pb-12 pt-28 text-white md:pb-16 md:pt-32">
        {/* A faint grid, faded out towards the bottom right so it never competes with
            the text sitting on it. */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              'linear-gradient(rgba(255,255,255,0.07) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.07) 1px, transparent 1px)',
            backgroundSize: '72px 72px',
            maskImage: 'radial-gradient(120% 90% at 20% 0%, #000 30%, transparent 75%)',
            WebkitMaskImage: 'radial-gradient(120% 90% at 20% 0%, #000 30%, transparent 75%)',
          }}
        />

        <div className="relative mx-auto w-full max-w-6xl px-6">
          <div className="flex max-w-[720px] flex-col gap-4">
            {eyebrow && <p className="text-[15px] opacity-85">{eyebrow}</p>}

            <h1 className="text-[35px] font-extrabold leading-[1.1] tracking-[-0.03em] md:text-[48px]">
              {title}
            </h1>

            {intro && (
              <p className="text-[16px] leading-[1.65] opacity-90 md:text-[18px]">{intro}</p>
            )}

            {actions && <div className="pt-2">{actions}</div>}
          </div>
        </div>
      </div>

      <div className="bg-canvas py-12 md:py-16">
        <div className="mx-auto w-full max-w-6xl px-6">{children}</div>
      </div>

      <Footer />
    </div>
  );
}

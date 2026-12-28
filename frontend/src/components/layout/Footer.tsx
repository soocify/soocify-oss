'use client';

import React from 'react';
import Link from 'next/link';
import {
  Facebook as FacebookIcon,
  Twitter as TwitterIcon,
  LinkedIn as LinkedInIcon,
  Instagram as InstagramIcon,
  YouTube as YouTubeIcon,
} from '@/components/icons';
import { DiscordIcon } from '@/components/icons/PlatformIcons';
import { DISCORD_INVITE_URL } from '@/config/community';

interface FooterLink {
  name: string;
  href: string;
}

interface FooterColumn {
  title: string;
  /** Shown under the heading when the whole group needs signing in. */
  note?: string;
  links: FooterLink[];
}

/**
 * Every page the app actually serves, grouped by who goes there. The list lives
 * in one place so a new route is added once — and so a link that points nowhere
 * is easy to spot.
 */
const columns: FooterColumn[] = [
  {
    title: 'Developers',
    links: [
      { name: 'Documentation', href: '/docs' },
      { name: 'API', href: '/api' },
      { name: 'Help Center', href: '/help' },
    ],
  },
];

const bottomLinks: FooterLink[] = [
  { name: 'Sign in', href: '/login' },
  { name: 'Create account', href: '/register' },
];

const socialLinks = [
  { name: 'Facebook', icon: <FacebookIcon />, href: 'https://facebook.com' },
  { name: 'X', icon: <TwitterIcon />, href: 'https://x.com' },
  { name: 'LinkedIn', icon: <LinkedInIcon />, href: 'https://linkedin.com' },
  { name: 'Instagram', icon: <InstagramIcon />, href: 'https://instagram.com' },
  { name: 'YouTube', icon: <YouTubeIcon />, href: 'https://youtube.com' },
  ...(DISCORD_INVITE_URL
    ? [{ name: 'Join our Discord', icon: <DiscordIcon size={24} />, href: DISCORD_INVITE_URL }]
    : []),
];

/**
 * Footer links share one treatment: dimmed until hovered, with a visible focus
 * ring. Stated once as a class rather than an sx object copied to each list.
 */
const linkClass =
  'text-sm leading-[1.9] text-white/75 no-underline transition-colors hover:text-[#7FA9FF] focus-visible:rounded focus-visible:outline-2 focus-visible:outline-[#7FA9FF] focus-visible:text-white';

export default function Footer() {
  return (
    <footer className="bg-neutral-900 pb-8 pt-16 text-white">
      <div className="mx-auto w-full max-w-6xl px-4">
        <div className="grid gap-8 md:grid-cols-12">
          <div className="md:col-span-3">
            <p className="mb-2 text-xl font-bold">Soocify</p>
            <p className="mb-4 max-w-[320px] text-sm text-white/75">
              {/* AGENCY DISABLED (later feature): was "One calendar for creators, brands and agencies." */}
              One calendar for creators and brands. Schedule, publish and measure
              everything you post.
            </p>
            <div className="flex gap-1">
              {socialLinks.map((social) => (
                <a
                  key={social.name}
                  href={social.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={social.name}
                  className="rounded-lg p-2 text-white/70 transition-colors hover:bg-white/10 hover:text-white"
                >
                  {social.icon}
                </a>
              ))}
            </div>
          </div>

          {columns.map((column) => (
            <div key={column.title} className="md:col-span-2">
              <p className="mb-1 text-sm font-bold">{column.title}</p>
              {column.note && (
                <p className="mb-2 text-xs text-white/50">{column.note}</p>
              )}
              <nav aria-label={column.title} className="flex flex-col">
                {column.links.map((link) => (
                  <Link key={link.name} href={link.href} className={linkClass}>
                    {link.name}
                  </Link>
                ))}
              </nav>
            </div>
          ))}
        </div>

        <hr className="my-8 border-white/10" />

        <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
          <p className="text-sm text-white/60">
            © {new Date().getFullYear()} Soocify. All rights reserved.
          </p>
          <div className="flex gap-6">
            {bottomLinks.map((link) => (
              <Link key={link.name} href={link.href} className={linkClass}>
                {link.name}
              </Link>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}

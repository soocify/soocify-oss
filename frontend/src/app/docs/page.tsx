'use client';

import React from 'react';
import Link from 'next/link';
import MarketingShell from '@/components/marketing/MarketingShell';

interface DocSection {
  title: string;
  description: string;
  items: { name: string; href: string; what: string }[];
}

const sections: DocSection[] = [
  {
    title: 'Start here',
    description: 'Get from an empty account to a post going out on its own.',
    items: [
      { name: 'Platform walkthrough', href: '/guide', what: 'Ten steps in the order you will do them.' },
      { name: 'Supported networks', href: '/integrations', what: 'What each of the twelve networks can do.' },
      { name: 'Plans and limits', href: '/#pricing', what: 'Accounts, posts and seats per plan.' },
    ],
  },
  {
    title: 'Day to day',
    description: 'The screens you will live in once posts are flowing.',
    items: [
      { name: 'Calendar', href: '/calendar', what: 'The month at a glance; drag to reschedule.' },
      { name: 'Composer', href: '/posts/create', what: 'Write once, adjust per network.' },
      { name: 'Approvals', href: '/posts/approvals', what: 'What waits for review, and why.' },
      { name: 'Analytics', href: '/analytics', what: 'Reach, engagement and growth per network.' },
    ],
  },
  {
    title: 'Administration',
    description: 'Who can do what, for whom, and on which plan.',
    items: [
      { name: 'Team members', href: '/users', what: 'Invite people; they set their own password.' },
      { name: 'Roles and permissions', href: '/roles', what: 'Who can publish without review.' },
      { name: 'Clients', href: '/clients', what: 'Separate spaces on agency plans.' },
      { name: 'Branding', href: '/branding', what: 'Your name and colours on client-facing screens.' },
      { name: 'Billing', href: '/billing', what: 'Plan, invoices and upgrades.' },
    ],
  },
  {
    title: 'Building on Soocify',
    description: 'Drive the platform from your own code.',
    items: [
      { name: 'API reference', href: '/api', what: 'Endpoints, authentication and examples.' },
      { name: 'API keys', href: '/developer', what: 'Create, scope and revoke keys.' },
      { name: 'Help centre', href: '/help', what: 'Answers to the common questions.' },
    ],
  },
];

export default function DocsPage() {
  return (
    <MarketingShell
      title="Documentation"
      intro="Everything about how Soocify works, arranged by when you will need it — setting up, running it, administering it, and building on it."
    >
      <div className="grid gap-8 md:grid-cols-2">
        {sections.map((section) => (
          <div key={section.title}>
            <h2 className="text-[20px] font-bold text-text">{section.title}</h2>
            <p className="mb-4 text-muted">{section.description}</p>

            <div className="flex flex-col gap-3">
              {section.items.map((item) => (
                <Link
                  key={item.name}
                  href={item.href}
                  // Lifting slightly on hover is what marks these as going somewhere;
                  // without it a bordered box reads as a panel rather than a link.
                  className="block rounded-[14px] border border-border bg-surface p-5 transition-[border-color,transform] duration-200 hover:-translate-y-0.5 hover:border-brand"
                >
                  <p className="font-bold text-text">{item.name}</p>
                  <p className="text-[15px] text-muted">{item.what}</p>
                </Link>
              ))}
            </div>
          </div>
        ))}
      </div>
    </MarketingShell>
  );
}

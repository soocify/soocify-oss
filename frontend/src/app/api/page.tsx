'use client';

import React from 'react';
import Link from 'next/link';
import MarketingShell from '@/components/marketing/MarketingShell';
import { Badge, TBody, TD, TH, THead, TR, Table } from '@/components/ui';

const BASE_URL = 'https://dev.soocify.com/v1';

interface Endpoint {
  method: 'GET' | 'POST';
  path: string;
  summary: string;
}

/**
 * Mirrors the public API controller. It is deliberately small: enough to wire
 * Soocify into someone else's automation without freezing our internals.
 */
const endpoints: Endpoint[] = [
  { method: 'GET', path: '/v1/ping', summary: 'Check a key works, and see what it can do' },
  { method: 'GET', path: '/v1/posts', summary: 'List posts, filtered by status' },
  { method: 'POST', path: '/v1/posts', summary: 'Create a post as a draft, or queued in a category' },
  { method: 'GET', path: '/v1/categories', summary: 'Content categories and their queues' },
  { method: 'POST', path: '/v1/categories/:id/posts', summary: 'Put an existing post into a category queue' },
  { method: 'POST', path: '/v1/links', summary: 'Shorten a URL' },
];

/** Dark in both themes: a terminal transcript is one of the few things that is. */
const CODE =
  'overflow-x-auto whitespace-pre rounded-xl bg-[#111318] p-5 font-mono text-[0.85rem] leading-[1.7] text-[#e6e6e6]';

const LINK = 'font-semibold text-brand no-underline hover:underline';

export default function ApiPage() {
  return (
    <MarketingShell
      title="Soocify API"
      intro="Create posts, queue them, list what is scheduled and shorten links — from your own code, with a key you issue yourself."
      actions={
        <Link
          href="/developer"
          className="inline-flex items-center rounded-lg bg-white px-6 py-2.5 font-bold text-[#0058FF] transition-colors hover:bg-[#F2F6FF]"
        >
          Get an API key
        </Link>
      }
    >
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <h2 className="mb-2 text-xl font-bold text-text">Authentication</h2>
          <p className="mb-4 text-text-muted">
            Create a key on the developer screen and send it as a bearer token. Keys
            carry scopes, so a key that only writes posts cannot read your analytics.
          </p>
          <pre className={CODE}>
            {`curl ${BASE_URL}/ping \\
  -H "Authorization: Bearer sk_live_…"`}
          </pre>

          <h2 className="mb-2 mt-10 text-xl font-bold text-text">Schedule a post</h2>
          <p className="mb-4 text-text-muted">
            Send the caption, the accounts it goes to, and when. Leave the time out to
            keep it as a draft.
          </p>
          <pre className={CODE}>
            {`curl -X POST ${BASE_URL}/posts \\
  -H "Authorization: Bearer sk_live_…" \\
  -H "Content-Type: application/json" \\
  -d '{
    "content": "Doors open at 9.",
    "socialAccountIds": ["acc_123"],
    "scheduledAt": "2026-03-04T09:00:00Z"
  }'`}
          </pre>

          <h2 className="mb-4 mt-10 text-xl font-bold text-text">Endpoints</h2>
          <div className="overflow-x-auto rounded-3xl border border-border bg-surface">
            <Table>
              <THead>
                <TR>
                  <TH>Method</TH>
                  <TH>Path</TH>
                  <TH>What it does</TH>
                </TR>
              </THead>
              <TBody>
                {endpoints.map((endpoint) => (
                  <TR key={`${endpoint.method} ${endpoint.path}`}>
                    <TD>
                      <Badge tone={endpoint.method === 'GET' ? 'neutral' : 'info'}>
                        {endpoint.method}
                      </Badge>
                    </TD>
                    <TD className="font-mono">{endpoint.path}</TD>
                    <TD className="text-text-muted">{endpoint.summary}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        </div>

        <div className="flex flex-col gap-4 lg:col-span-5">
          <section className="rounded-3xl border border-border bg-surface p-6">
            <h2 className="mb-2 text-lg font-bold text-text">Base URL</h2>
            <p className="break-all font-mono text-[0.9rem] text-text">{BASE_URL}</p>
            <p className="mt-3 text-[0.9rem] text-text-muted">
              The public API sits on its own version, separate from the app&apos;s internal
              one, so what you build against does not move when the app does.
            </p>
          </section>

          <section className="rounded-3xl border border-border bg-surface p-6">
            <h2 className="mb-2 text-lg font-bold text-text">Errors</h2>
            <p className="text-[0.9rem] leading-[1.8] text-text-muted">
              A missing or malformed key returns 401 with the header it expected.
              A key without the right scope returns 403. Anything the network itself
              rejects comes back with the network&apos;s own reason attached.
            </p>
          </section>

          <section className="rounded-3xl border border-border bg-surface p-6">
            <h2 className="mb-2 text-lg font-bold text-text">Before you start</h2>
            <div className="flex flex-col gap-2">
              <Link href="/developer" className={LINK}>
                Create and revoke keys
              </Link>
              <Link href="/docs" className={LINK}>
                See which networks are supported
              </Link>
              <Link href="/docs" className={LINK}>
                Walk through the platform first
              </Link>
            </div>
          </section>
        </div>
      </div>
    </MarketingShell>
  );
}

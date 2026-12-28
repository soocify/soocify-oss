'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Search as SearchIcon,
  HelpOutline as HelpIcon,
  PlayArrow as TourIcon,
} from '@/components/icons';
import { Badge, Button, Card, CardBody, Input } from '@/components/ui';
import { PLATFORM_TOUR } from '@/content/help/tour';
import { useHelp } from '@/components/help/HelpProvider';
import { HELP_CATEGORY_ORDER, HELP_GUIDES } from '@/content/help/guides';

/**
 * Every guide in one place, for reading rather than rescuing.
 *
 * The panel is for someone stuck mid-task; this page is for someone learning
 * the product on purpose. Both read the same guides, so neither can go stale
 * while the other is updated.
 */
export default function HelpCentrePage() {
  const router = useRouter();
  const { openHelp, startTour } = useHelp();
  const [query, setQuery] = useState('');

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return HELP_GUIDES;

    return HELP_GUIDES.filter((guide) =>
      [guide.title, guide.summary, guide.category, ...guide.sections.map((s) => s.heading)]
        .join(' ')
        .toLowerCase()
        .includes(needle),
    );
  }, [query]);

  return (
    <>
      <div className="mx-auto max-w-5xl px-6 py-6">
        <div className="mb-1 flex items-center gap-2">
          <HelpIcon className="text-brand" />
          <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">
            Help &amp; guides
          </h1>
        </div>
        <p className="mb-6 text-sm text-muted">
          How each part of Soocify works, with the steps and a worked example. The question
          mark beside any feature opens the same guide without leaving your work.
        </p>

        <div className="mb-8 flex flex-wrap items-center gap-4 rounded-[14px] border border-border bg-surface p-5">
          <div className="min-w-[260px] flex-1">
            <p className="text-[15px] font-semibold text-text">New here? Take the guided tour</p>
            <p className="mt-0.5 text-[13px] text-muted">
              {PLATFORM_TOUR.length} steps, about five minutes. It opens each page as you go,
              with Next and Back to move at your own pace.
            </p>
          </div>
          <Button variant="primary" icon={<TourIcon />} onClick={() => startTour(0)}>
            Start the tour
          </Button>
        </div>

        <Input
          placeholder="Search the guides — categories, approvals, inbox…"
          value={query}
          onChange={event => setQuery(event.target.value)}
          fieldClassName="mb-8 max-w-[480px]"
          icon={<SearchIcon fontSize="small" />}
        />

        {matches.length === 0 && (
          <p className="text-[13px] text-muted">
            Nothing matches “{query}”. Try a feature name — categories, inbox, approvals.
          </p>
        )}

        {HELP_CATEGORY_ORDER.map(category => {
          const inCategory = matches.filter(guide => guide.category === category);
          if (inCategory.length === 0) return null;

          return (
            <div key={category} className="mb-8">
              <p className="text-[11px] font-semibold uppercase tracking-[1px] text-subtle">
                {category}
              </p>
              <div className="mt-2 grid gap-4 sm:grid-cols-2 md:grid-cols-3">
                {inCategory.map(guide => (
                  <Card key={guide.id} className="h-full">
                    <button
                      type="button"
                      onClick={() => openHelp(guide.id)}
                      className="h-full w-full text-left transition-colors hover:bg-surface-muted"
                    >
                      <CardBody>
                        <p className="mb-1 text-[15px] font-semibold text-text">{guide.title}</p>
                        <p className="mb-3 text-[13px] leading-relaxed text-muted">
                          {guide.summary}
                        </p>
                        <Badge>{guide.sections.length} sections</Badge>
                      </CardBody>
                    </button>
                  </Card>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

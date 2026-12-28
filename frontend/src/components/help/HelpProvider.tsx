'use client';

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Badge,
  Button,
  IconButton,
  Input,
  ProgressBar,
  Tooltip,
} from '@/components/ui';
import {
  ArrowBack as BackIcon,
  ArrowForward as NextIcon,
  Close as CloseIcon,
  HelpOutline as HelpIcon,
  NorthEast as GoIcon,
  PlayArrow as TourIcon,
  Search as SearchIcon,
} from '@/components/icons';
import { PLATFORM_TOUR } from '@/content/help/tour';
import {
  HELP_CATEGORY_ORDER,
  HELP_GUIDES,
  findGuide,
  type HelpGuide,
} from '@/content/help/guides';

interface HelpApi {
  /** Open the panel. With a topic, straight to that guide; without, at the list. */
  openHelp: (topic?: string) => void;
  /** Walk the platform from the beginning, or resume at a given step. */
  startTour: (stepIndex?: number) => void;
  closeHelp: () => void;
}

const HelpContext = createContext<HelpApi | null>(null);

/**
 * Help, in a panel beside the work rather than a page instead of it.
 *
 * Opening a guide must not lose what someone was doing — that is the whole
 * reason this is a drawer and not a route. The one exception is a step that
 * offers to take them somewhere: they asked to go, so the panel closes behind
 * them and they arrive on the page the step describes.
 */
export function useHelp(): HelpApi {
  const help = useContext(HelpContext);

  if (!help) {
    throw new Error('useHelp must be used inside <HelpProvider>');
  }

  return help;
}

export function HelpProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  // null when not touring. The panel stays mounted above the router, so the
  // tour survives the navigation it performs — which is what lets it drive.
  const [tourStep, setTourStep] = useState<number | null>(null);

  const openHelp = useCallback((next?: string) => {
    setTopic(next ?? null);
    setTourStep(null);
    setQuery('');
    setOpen(true);
  }, []);

  const closeHelp = useCallback(() => setOpen(false), []);

  const startTour = useCallback(
    (stepIndex = 0) => {
      const index = Math.min(Math.max(stepIndex, 0), PLATFORM_TOUR.length - 1);
      setTopic(null);
      setTourStep(index);
      setOpen(true);
      router.push(PLATFORM_TOUR[index].href);
    },
    [router],
  );

  const api = useMemo(
    () => ({ openHelp, startTour, closeHelp }),
    [openHelp, startTour, closeHelp],
  );

  const guide = topic ? findGuide(topic) : undefined;

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return HELP_GUIDES;

    return HELP_GUIDES.filter((entry) =>
      [entry.title, entry.summary, entry.category, ...entry.sections.map((s) => s.heading)]
        .join(' ')
        .toLowerCase()
        .includes(needle),
    );
  }, [query]);

  const goTo = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  return (
    <HelpContext.Provider value={api}>
      {children}
      {/* A drawer beside the work, not a route: opening help must not lose
          what someone was in the middle of. */}
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <button
            type="button"
            aria-label="Close help"
            onClick={closeHelp}
            className="absolute inset-0 bg-black/40"
          />
          <aside className="relative flex h-full w-full max-w-full flex-col border-l border-border bg-surface sm:w-[460px]">
            <div className="flex items-center gap-2 p-4 pb-2">
              {(guide || tourStep !== null) && (
                <IconButton
                  label="Back to all guides"
                  onClick={() => {
                    setTopic(null);
                    setTourStep(null);
                  }}
                >
                  <BackIcon fontSize="small" />
                </IconButton>
              )}
              <HelpIcon fontSize="small" className="text-brand" />
              <p className="flex-1 text-lg font-semibold text-text">
                {tourStep !== null ? 'Guided tour' : guide ? guide.title : 'Help'}
              </p>
              <IconButton label="Close help" onClick={closeHelp}>
                <CloseIcon fontSize="small" />
              </IconButton>
            </div>
            <hr className="border-border" />

            {tourStep !== null ? (
              <TourView
                index={tourStep}
                onStep={(next) => {
                  setTourStep(next);
                  router.push(PLATFORM_TOUR[next].href);
                }}
                onOpenGuide={(id) => {
                  setTourStep(null);
                  setTopic(id);
                }}
                onAction={(param) => {
                  // The panel stays open: the point is to read the step while the
                  // form it describes is on screen beside it.
                  router.push(`${PLATFORM_TOUR[tourStep].href}?tour=${param}`);
                }}
                onFinish={() => setTourStep(null)}
              />
            ) : guide ? (
              <GuideView guide={guide} onOpenGuide={setTopic} onNavigate={goTo} />
            ) : (
              <GuideList
                guides={matches}
                query={query}
                onQueryChange={setQuery}
                onOpenGuide={setTopic}
                onStartTour={() => startTour(0)}
              />
            )}
          </aside>
        </div>
      )}
    </HelpContext.Provider>
  );
}

function GuideList({
  guides,
  query,
  onQueryChange,
  onOpenGuide,
  onStartTour,
}: {
  guides: HelpGuide[];
  query: string;
  onQueryChange: (value: string) => void;
  onOpenGuide: (id: string) => void;
  onStartTour: () => void;
}) {
  return (
    <div className="flex-1 overflow-y-auto pb-8">
      <div className="px-4 pt-4">
        <Button
          fullWidth
          variant="primary"
          className="mb-2"
          icon={<TourIcon fontSize="small" />}
          onClick={onStartTour}
        >
          Take the guided tour
        </Button>
        <p className="text-xs text-text-muted">
          Ten steps, about five minutes. It opens each page as you go.
        </p>
      </div>

      <div className="p-4">
        <Input
          autoFocus
          placeholder="Search the guides"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          icon={<SearchIcon fontSize="small" />}
        />
      </div>

      {guides.length === 0 && (
        <p className="px-4 text-sm text-text-muted">
          Nothing matches “{query}”. Try a feature name — categories, inbox, approvals.
        </p>
      )}

      {HELP_CATEGORY_ORDER.map((category) => {
        const inCategory = guides.filter((entry) => entry.category === category);
        if (inCategory.length === 0) return null;

        return (
          <div key={category} className="mb-2">
            <p className="px-4 text-[11px] uppercase tracking-widest text-text-muted">
              {category}
            </p>
            <ul>
              {inCategory.map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => onOpenGuide(entry.id)}
                    className="w-full px-4 py-2 text-left transition-colors hover:bg-surface-muted"
                  >
                    <span className="block text-sm font-semibold text-text">{entry.title}</span>
                    <span className="block text-xs text-text-muted">{entry.summary}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

function GuideView({
  guide,
  onOpenGuide,
  onNavigate,
}: {
  guide: HelpGuide;
  onOpenGuide: (id: string) => void;
  onNavigate: (href: string) => void;
}) {
  return (
    <div className="flex-1 overflow-y-auto p-4 pb-12">
      <Badge className="mb-2">{guide.category}</Badge>
      <p className="mb-4 text-sm text-text-muted">{guide.summary}</p>

      {guide.href && (
        <Button size="sm" className="mb-6" onClick={() => onNavigate(guide.href!)}>
          Take me there
          <GoIcon style={{ fontSize: 14 }} />
        </Button>
      )}

      {guide.sections.map((section) => (
        <div key={section.heading} className="mb-6">
          <p className="mb-1 text-sm font-bold text-text">{section.heading}</p>

          {section.body && (
            <p className={`text-sm text-text-muted ${section.steps ? 'mb-3' : ''}`}>
              {section.body}
            </p>
          )}

          {section.steps && (
            <ol className="m-0 list-decimal pl-5">
              {section.steps.map((step) => (
                <li key={step.text} className="mb-2 text-sm text-text-muted">
                  {step.text}
                  {step.href && (
                    <button
                      type="button"
                      onClick={() => onNavigate(step.href!)}
                      className="ml-2 inline-flex items-center gap-0.5 text-brand hover:underline"
                    >
                      {step.hrefLabel || 'Take me there'}
                      <GoIcon style={{ fontSize: 14 }} />
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )}

          {section.example && (
            <div className="mt-3 rounded border-l-[3px] border-brand bg-surface-muted p-3">
              <p className="mb-1 text-xs font-bold text-text">{section.example.title}</p>
              <p className="text-sm text-text-muted">{section.example.body}</p>
            </div>
          )}

          {section.note && (
            <p className="mt-3 text-xs italic text-warning">{section.note}</p>
          )}
        </div>
      ))}

      <GuidePager guide={guide} onOpenGuide={onOpenGuide} />

      {guide.related && guide.related.length > 0 && (
        <>
          <hr className="mb-4 border-border" />
          <p className="text-[11px] uppercase tracking-widest text-text-muted">Read next</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {guide.related.map((id) => {
              const related = findGuide(id);
              if (!related) return null;

              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onOpenGuide(id)}
                  className="rounded-full border border-border px-3 py-1 text-[13px] text-text transition-colors hover:border-brand hover:text-brand"
                >
                  {related.title}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The question mark that sits beside a feature. Opens this page's guide.
 */
export function HelpButton({
  topic,
  label,
  size = 'small',
}: {
  topic: string;
  /** Tooltip text. Defaults to the guide's own title. */
  label?: string;
  size?: 'small' | 'medium';
}) {
  const { openHelp } = useHelp();
  const guide = findGuide(topic);

  // A topic that no longer exists renders nothing rather than opening an empty
  // panel — a renamed guide should lose its icon, not break the page.
  if (!guide) return null;

  return (
    <Tooltip title={label || `Help: ${guide.title}`}>
      <IconButton
        label={`Help: ${guide.title}`}
        className={size === 'small' ? undefined : 'h-10 w-10'}
        onClick={() => openHelp(topic)}
      >
        <HelpIcon fontSize={size === 'small' ? 'small' : 'medium'} />
      </IconButton>
    </Tooltip>
  );
}

/**
 * Previous and next guide, in the order they are declared.
 *
 * Someone learning the product reads straight through; someone rescuing
 * themselves jumps. Paging costs one row and serves the first without getting
 * in the way of the second.
 */
function GuidePager({
  guide,
  onOpenGuide,
}: {
  guide: HelpGuide;
  onOpenGuide: (id: string) => void;
}) {
  const index = HELP_GUIDES.findIndex((entry) => entry.id === guide.id);
  const previous = index > 0 ? HELP_GUIDES[index - 1] : null;
  const next = index >= 0 && index < HELP_GUIDES.length - 1 ? HELP_GUIDES[index + 1] : null;

  return (
    <div className="mb-6 mt-2 flex justify-between gap-2">
      <Button
        size="sm"
        icon={<BackIcon fontSize="small" />}
        disabled={!previous}
        onClick={() => previous && onOpenGuide(previous.id)}
      >
        {previous ? previous.title : 'Start of guides'}
      </Button>
      <Button size="sm" disabled={!next} onClick={() => next && onOpenGuide(next.id)}>
        {next ? next.title : 'End of guides'}
        <NextIcon fontSize="small" />
      </Button>
    </div>
  );
}

/**
 * One step of the guided tour.
 *
 * Next and Back move the reader and the page together: advancing routes to the
 * step's own page, so the thing being described is on screen beside the words
 * describing it.
 */
function TourView({
  index,
  onStep,
  onOpenGuide,
  onAction,
  onFinish,
}: {
  index: number;
  onStep: (next: number) => void;
  onOpenGuide: (id: string) => void;
  onAction: (param: string) => void;
  onFinish: () => void;
}) {
  const step = PLATFORM_TOUR[index];
  const total = PLATFORM_TOUR.length;
  const isLast = index === total - 1;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ProgressBar value={((index + 1) / total) * 100} />

      <div className="flex-1 overflow-y-auto p-4">
        <p className="text-[11px] uppercase tracking-widest text-text-muted">
          Step {index + 1} of {total}
        </p>
        <p className="mb-2 text-lg font-bold text-text">{step.title}</p>
        <p className="mb-4 text-sm text-text-muted">{step.details}</p>

        {step.todo && (
          <>
            <p className="mb-1 text-sm font-bold text-text">Try it here</p>
            <ol className="m-0 mb-4 list-decimal pl-5">
              {step.todo.map((item) => (
                <li key={item} className="mb-1.5 text-sm text-text-muted">
                  {item}
                </li>
              ))}
            </ol>
          </>
        )}

        {step.note && <p className="mb-4 text-xs italic text-warning">{step.note}</p>}

        <div className="flex flex-wrap gap-2">
          {step.action && (
            <Button
              size="sm"
              variant="primary"
              icon={<TourIcon fontSize="small" />}
              onClick={() => onAction(step.action!.param)}
            >
              {step.action.label}
            </Button>
          )}
          {step.guide && (
            <Button size="sm" onClick={() => onOpenGuide(step.guide!)}>
              Read the full guide
            </Button>
          )}
        </div>
      </div>

      <hr className="border-border" />
      <div className="flex gap-2 p-4">
        <Button
          icon={<BackIcon fontSize="small" />}
          disabled={index === 0}
          onClick={() => onStep(index - 1)}
        >
          Back
        </Button>
        <div className="flex-1" />
        {isLast ? (
          <Button variant="primary" onClick={onFinish}>
            Finish
          </Button>
        ) : (
          <Button variant="primary" onClick={() => onStep(index + 1)}>
            Next
            <NextIcon fontSize="small" />
          </Button>
        )}
      </div>
    </div>
  );
}

'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Alert, Button, Card, CardBody, IconButton, Tabs, Tooltip } from '@/components/ui';
import {
  ArrowBack as BackIcon,
  ContentCopy as CopyIcon,
  Check as CheckIcon,
  OpenInNew as ExternalIcon,
} from '@/components/icons';
import { API_URL } from '@/services/api';
import {
  INTEGRATIONS,
  MCP_URL_PLACEHOLDER,
  type Integration,
} from '@/content/integrations';

/**
 * Everything that can drive Soocify from outside it.
 *
 * The page reads as a list of integrations, but there is only one thing behind
 * it: the Soocify MCP server. Claude, ChatGPT, Perplexity and Cursor are all MCP
 * clients, so each card is setup instructions rather than a separate build.
 */
export default function IntegrationsPage() {
  const router = useRouter();
  const [selected, setSelected] = useState<Integration | null>(null);

  // The address of this deployment's own server, so the instructions can be
  // copied and used rather than edited first.
  const mcpUrl = useMemo(() => `${API_URL}/mcp`, []);
  const fill = (text: string) => text.split(MCP_URL_PLACEHOLDER).join(mcpUrl);

  return (
    <>
      <div className="w-full">
        {selected ? (
          <IntegrationDetail
            integration={selected}
            fill={fill}
            onBack={() => setSelected(null)}
            onCreateKey={() => router.push('/developer')}
          />
        ) : (
          <>
            <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Integrations</h1>
            <p className="mt-1 text-sm text-text-muted">
              Extend Soocify with agents and automation.
            </p>
            <p className="mb-6 mt-2 max-w-2xl text-sm text-text-muted">
              Each of these connects to the same Soocify MCP server, so an assistant can see
              what is scheduled, draft posts and queue them for you. Anything an assistant
              writes is saved as a draft — publishing stays with a person.
            </p>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {INTEGRATIONS.map((integration) => (
                <button
                  key={integration.id}
                  type="button"
                  onClick={() => setSelected(integration)}
                  className="rounded-xl border border-border bg-surface p-4 text-left transition-colors hover:border-border-strong hover:bg-surface-muted"
                >
                  <div className="mb-2 flex items-center gap-3">
                    <span className="flex size-10 items-center justify-center rounded-lg bg-surface-sunken text-xl">
                      {integration.glyph}
                    </span>
                    <span>
                      <span className="block font-bold text-text">{integration.name}</span>
                      <span className="block text-xs text-text-muted">
                        {integration.category}
                      </span>
                    </span>
                  </div>
                  <span className="block text-sm text-text-muted">{integration.tagline}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

function IntegrationDetail({
  integration,
  fill,
  onBack,
  onCreateKey,
}: {
  integration: Integration;
  fill: (text: string) => string;
  onBack: () => void;
  onCreateKey: () => void;
}) {
  const [tab, setTab] = useState(integration.tabs[0]?.label ?? '');
  const steps = integration.tabs.find((entry) => entry.label === tab)?.steps ?? [];

  return (
    <div>
      <Button variant="ghost" onClick={onBack} className="mb-4">
        <BackIcon fontSize="small" />
        All integrations
      </Button>

      <div className="mb-4 flex items-center gap-3">
        <span className="flex size-12 items-center justify-center rounded-xl bg-surface-sunken text-2xl">
          {integration.glyph}
        </span>
        <div>
          <h1 className="text-xl font-bold text-text">{integration.name}</h1>
          <p className="text-sm text-text-muted">{integration.tagline}</p>
        </div>
      </div>

      <p className="mb-6 max-w-2xl text-text-muted">{integration.description}</p>

      {integration.tabs.length > 1 && (
        <Tabs
          items={integration.tabs.map((entry) => ({ id: entry.label, label: entry.label }))}
          value={tab}
          onChange={setTab}
          className="mb-4"
        />
      )}

      <Card className="mb-6">
        <CardBody className="space-y-6">
          {steps.map((step, index) => (
            <div key={step.title} className="flex gap-3">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-bold text-white">
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-text">{step.title}</p>
                {step.body && <p className="mt-0.5 text-sm text-text-muted">{step.body}</p>}
                {step.title === 'Create an API key' && (
                  <Button size="sm" variant="ghost" onClick={onCreateKey} className="mt-1">
                    Open Developer settings
                  </Button>
                )}
                {step.command && <CopyBlock text={fill(step.command)} />}
                {step.link && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="mt-1"
                    onClick={() => window.open(step.link!.href, '_blank', 'noopener,noreferrer')}
                  >
                    {step.link.label}
                    <ExternalIcon style={{ fontSize: 14 }} />
                  </Button>
                )}
              </div>
            </div>
          ))}
        </CardBody>
      </Card>

      {integration.examplePrompts && integration.examplePrompts.length > 0 && (
        <>
          <h2 className="text-base font-bold text-text">Try it out</h2>
          <p className="mb-3 text-sm text-text-muted">Copy any of these to get started.</p>
          {integration.examplePrompts.map((prompt) => (
            <CopyBlock key={prompt} text={prompt} plain />
          ))}
        </>
      )}

      <Alert tone="info" className="mt-6">
        These integrations use large language models. A model can misread a request, so check
        anything it drafted before you publish it. Assistants can create drafts and read your
        schedule; they cannot publish to a connected account.
      </Alert>
    </div>
  );
}

/** A copyable line. Copying is the whole point of these blocks, so the button is always there. */
function CopyBlock({ text, plain = false }: { text: string; plain?: boolean }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be refused. The text is on screen and selectable,
      // so there is nothing to recover from.
    }
  };

  return (
    <div
      className={`mt-2 flex items-start gap-2 rounded-lg border border-border bg-surface-sunken p-3 ${
        plain ? 'mb-2' : ''
      }`}
    >
      <pre
        className={`m-0 flex-1 whitespace-pre-wrap break-all ${
          plain ? 'font-sans text-sm' : 'font-mono text-xs'
        } text-text`}
      >
        {text}
      </pre>
      <Tooltip title={copied ? 'Copied' : 'Copy'}>
        <IconButton label="Copy" onClick={copy}>
          {copied ? (
            <CheckIcon fontSize="small" className="text-success" />
          ) : (
            <CopyIcon fontSize="small" />
          )}
        </IconButton>
      </Tooltip>
    </div>
  );
}

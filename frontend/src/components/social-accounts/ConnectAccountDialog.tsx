'use client';

import React, { useEffect, useState } from 'react';
import { Alert, Button, Input, Modal, OptionCard, Switch } from '@/components/ui';
import api from '@/services/api';
import { describeScope } from '@/data/scopeLabels';
import { cn } from '@/components/ui/cn';
import { PlatformIcon } from '@/config/platforms';
import { platformInstructions } from '@/data/platformInstructions';
import { PlatformType } from '@/types/post';
import { WhatsAppEmbeddedSignup } from './WhatsAppEmbeddedSignup';

interface Platform {
  id: string;
  name: string;
  color: string;
  connectMethod: string;
  scopes: string[];
}

export interface ConnectAccountDialogProps {
  open: boolean;
  onClose: () => void;
  platform: Platform | null;
  method: 'oauth' | 'manual';
  onMethodChange: (method: 'oauth' | 'manual') => void;
  values: Record<string, string>;
  onValuesChange: (values: Record<string, string>) => void;
  error?: string | null;
  onDismissError: () => void;
  connecting?: boolean;
  onOAuthConnect: () => void;
  onManualConnect: () => void;
  /** For agencies: makes clear which client (or agency) this channel is being integrated for. */
  targetLabel?: { name: string; logoUrl?: string | null; isClient?: boolean } | null;
  /** Client the channel is for (agencies); used by WhatsApp's one-click signup. */
  clientId?: string;
  /** Called after a channel connected without the dialog's own buttons (WhatsApp signup). */
  onConnected?: () => void;
}

/**
 * Connecting a channel.
 *
 * Two screens rather than one: how to connect, then the details for the route chosen.
 * The old dialog put both on top of each other behind a tab strip, which meant the first
 * thing anyone saw was a wall of developer-portal instructions they mostly did not need —
 * OAuth is the right answer for nearly every channel, and it was the quieter of the two.
 *
 * So the choice is made explicitly, on cards big enough to carry the caveat that decides
 * it, and the step that follows only ever shows one route's worth of content.
 */
export function ConnectAccountDialog({
  open,
  onClose,
  platform,
  method,
  onMethodChange,
  values,
  onValuesChange,
  error,
  onDismissError,
  connecting,
  onOAuthConnect,
  onManualConnect,
  targetLabel,
  clientId,
  onConnected,
}: ConnectAccountDialogProps) {
  // Credentials-only channels (such as WhatsApp Business) have no OAuth redirect, so
  // the method picker would ask a question with only one answer.
  const credentialsOnly = platform?.connectMethod === 'credentials';

  const [step, setStep] = useState<'method' | 'details'>('method');
  const [helpOpen, setHelpOpen] = useState(false);

  // What the backend will actually send to the provider, which is not always what this
  // app's own catalogue says: several scope lists are environment-overridable.
  const [liveScopes, setLiveScopes] = useState<Record<string, string[]> | null>(null);

  useEffect(() => {
    if (!open || liveScopes) return;

    api
      .getPlatformScopes()
      .then(({ data }) => setLiveScopes(data?.data || data || {}))
      // The catalogue's own list stands in. Worth showing something over showing nothing,
      // and this is a display detail — it must not block connecting an account.
      .catch(() => setLiveScopes({}));
  }, [open, liveScopes]);

  // Each time the dialog opens it opens on the first screen — reopening it after a failed
  // attempt and landing halfway through the previous one is disorienting.
  useEffect(() => {
    if (open) {
      setStep(credentialsOnly ? 'details' : 'method');
      setHelpOpen(false);
    }
  }, [open, credentialsOnly, platform?.id]);

  if (!platform) return null;

  const guide = platformInstructions[platform.id];
  const requiredFields = (guide?.requiredFields || []).filter(field => field.required);
  const formComplete =
    requiredFields.length > 0 &&
    requiredFields.every(field => (values[field.field] || '').trim());

  const setValue = (field: string, value: string) =>
    onValuesChange({ ...values, [field]: value });

  const onMethod = step === 'method';
  const onDetails = step === 'details';

  const primaryDisabled = onDetails && method === 'manual' && !formComplete;

  const canGoBack = onDetails && !credentialsOnly;
  const back = () => setStep('method');

  const advance = () => {
    if (onMethod) {
      setStep('details');
      return;
    }
    if (method === 'oauth') onOAuthConnect();
    else onManualConnect();
  };

  const primaryLabel = onDetails
    ? method === 'oauth'
      ? `Connect with ${platform.name}`
      : credentialsOnly
        ? `Connect ${platform.name}`
        : 'Save credentials'
    : 'Continue';

  // The scopes the backend will actually request, falling back to the catalogue's copy
  // while that is still loading or if the request failed.
  const scopes = liveScopes?.[platform.id]?.length
    ? liveScopes[platform.id]
    : platform.scopes;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setHelpOpen(value => !value)}
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-muted transition-colors hover:text-text"
            aria-expanded={helpOpen}
          >
            Need help
            <svg
              viewBox="0 0 20 20"
              fill="none"
              aria-hidden="true"
              className={cn('h-3.5 w-3.5 transition-transform', helpOpen && 'rotate-180')}
            >
              <path d="m5 8 5 5 5-5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
            </svg>
          </button>

          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={advance}
              loading={connecting}
              disabled={primaryDisabled}
            >
              {primaryLabel}
            </Button>
          </div>
        </div>
      }
    >
      {/* Back sits inside the body rather than in a header bar of its own: the Modal
          already owns the top-right close, and two chrome rows for one dialog is one
          too many. */}
      {canGoBack && (
        <button
          type="button"
          onClick={back}
          className="absolute left-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-muted transition-colors hover:bg-surface-muted hover:text-text"
          aria-label="Back"
        >
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="h-4 w-4">
            <path d="M12 4 6 10l6 6" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}

      <div className="mx-auto max-w-[560px] py-2">
        {/* Soocify → channel. Says what is about to be joined to what, which is the one
            thing a connect dialog should never leave ambiguous. */}
        <div className="flex items-center justify-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-text text-[15px] font-extrabold text-surface">
            S
          </span>
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="h-4 w-4 text-subtle">
            <path d="M4 8h16l-4-4M20 16H4l4 4" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <PlatformIcon platform={platform.id} size={26} style={{ color: platform.color }} />
        </div>

        {/* Not the button's label: a heading and the button under it saying the same
            four words reads as a stutter, and the heading is the one that can afford
            to say which account is being connected. */}
        <h2 className="mt-5 text-center text-[22px] font-bold tracking-[-0.01em] text-text">
          {onMethod || method === 'oauth'
            ? `Connect your ${platform.name} account`
            : `Set up ${platform.name} manually`}
        </h2>

        {targetLabel && (
          <div className="mt-3 flex justify-center">
            <span className="inline-flex items-center gap-2 rounded-full border border-border bg-surface-muted px-3 py-1 text-[12px] font-medium text-text">
              <span className="text-subtle">Integrating for</span>
              {targetLabel.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={targetLabel.logoUrl}
                  alt={targetLabel.name}
                  className="h-4 w-4 rounded object-cover"
                />
              ) : (
                <span className="flex h-4 w-4 items-center justify-center rounded bg-brand/15 text-[10px] font-bold text-brand">
                  {targetLabel.name.charAt(0).toUpperCase()}
                </span>
              )}
              <span className="font-semibold">{targetLabel.name}</span>
            </span>
          </div>
        )}
        <p className="mt-1.5 text-center text-[13px] text-muted">
          {onMethod
            ? 'Choose how Soocify should get access. You can disconnect at any time.'
            : method === 'oauth'
              ? `You will be sent to ${platform.name} to authorise Soocify.`
              : platform.id === PlatformType.BLUESKY
                ? 'Enter your Bluesky handle and an app password from Bluesky settings.'
                : `Paste the credentials from ${platform.name}'s developer portal.`}
        </p>

        {error && (
          <Alert tone="danger" className="mt-5" onClose={onDismissError}>
            {error}
          </Alert>
        )}

        <div className="mt-6">
          {onMethod ? (
            <div className="flex flex-col gap-3">
              <OptionCard
                name="connect-method"
                selected={method === 'oauth'}
                onSelect={() => onMethodChange('oauth')}
                icon={
                  <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="h-5 w-5">
                    <path d="M8.5 11.5 15 5m0 0h-3.5M15 5v3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M13 12v2.5A1.5 1.5 0 0 1 11.5 16h-6A1.5 1.5 0 0 1 4 14.5v-6A1.5 1.5 0 0 1 5.5 7H8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                  </svg>
                }
                title="Quick connect"
                description={`Sign in at ${platform.name} and approve Soocify. Nothing to copy, and no password is ever shared with us. Recommended.`}
              />

              <OptionCard
                name="connect-method"
                selected={method === 'manual'}
                onSelect={() => onMethodChange('manual')}
                disabled={!guide}
                icon={
                  <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="h-5 w-5">
                    <path d="M11.5 8.5a3 3 0 1 0-3.2 3L7 13H5.5v1.5H4V16H2.5v-2l4.8-4.8a3 3 0 0 0 4.2-.7Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                    <circle cx="13.5" cy="6.5" r="4.5" stroke="currentColor" strokeWidth="1.6" />
                  </svg>
                }
                title="Manual setup"
                description={
                  guide
                    ? platform.id === PlatformType.BLUESKY
                      ? 'Create an app password in Bluesky settings and paste it here. Use this if you prefer app passwords over OAuth sign-in.'
                      : `Generate an access token in ${platform.name}'s developer portal and paste it here. Use this when quick connect is blocked, or the token belongs to an app you own.`
                    : `${platform.name} has no manual route — quick connect is the only way in.`
                }
              />
            </div>
          ) : method === 'oauth' ? (
            <div className="flex flex-col gap-4">
              <div className="rounded-[12px] border border-border bg-surface-muted p-4">
                <p className="text-[13px] font-semibold text-text">Soocify will be able to</p>
                <ul className="mt-2.5 flex flex-col gap-1.5">
                  {scopes.map(scope => (
                    <li key={scope} className="flex items-start gap-2 text-[13px] text-muted">
                      <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="mt-[3px] h-3.5 w-3.5 shrink-0 text-success">
                        <path d="m4 10.5 4 4 8-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                      <span>{describeScope(scope)}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {platform.id === PlatformType.BLUESKY && (
                <Input
                  label="Handle or custom PDS (optional)"
                  placeholder="yourname.bsky.social"
                  hint="Leave blank to sign in at bsky.social. Only needed if your account is on a self-hosted PDS or you want to pre-fill your handle."
                  value={values.blueskyHandle || ''}
                  onChange={event => setValue('blueskyHandle', event.target.value)}
                />
              )}

              {platform.id === PlatformType.DISCORD && (
                <div className="rounded-[12px] border border-border p-4">
                  <Switch
                    checked={values.discordManage === '1'}
                    onChange={on => setValue('discordManage', on ? '1' : '')}
                    label="Allow server management"
                  />
                  <p className="mt-2 text-[12.5px] leading-[1.55] text-muted">
                    Lets you (and Claude through Soocify&apos;s MCP, when you confirm) create channels and
                    roles, write the rules, set up AutoMod, change server settings, and time out, kick or
                    ban members. Leave off to only post, pin and run events.
                  </p>
                </div>
              )}

              {platform.id === PlatformType.DISCORD ? (
                <Alert tone="info">
                  Discord will ask which server to add the bot to. You need the Manage Server
                  permission there. Connect each server you want to post to.
                </Alert>
              ) : (
                <Alert tone="warning">
                  Check you are signed in to the right {platform.name} account in this browser
                  first — the connection follows whoever is already logged in there.
                </Alert>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-5">
              {platform.id === PlatformType.WHATSAPP && onConnected && (
                <WhatsAppEmbeddedSignup clientId={clientId} onConnected={onConnected} />
              )}
              {guide && guide.steps.length > 0 && (
                <ol className="flex flex-col gap-3">
                  {guide.steps.map((stepItem, index) => (
                    <li key={stepItem.title} className="flex gap-3">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-muted text-[12px] font-semibold text-muted">
                        {index + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-semibold text-text">{stepItem.title}</p>
                        <p className="mt-0.5 text-[13px] leading-[1.6] text-muted">
                          {stepItem.description}
                        </p>
                        {stepItem.link && (
                          <a
                            href={stepItem.link}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-1 inline-block text-[13px] font-medium text-brand hover:underline"
                          >
                            Open →
                          </a>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              )}

              <div className="flex flex-col gap-3">
                {(guide?.requiredFields || []).map(field => (
                  <Input
                    key={field.field}
                    label={field.label}
                    hint={field.description}
                    required={field.required}
                    value={values[field.field] || ''}
                    onChange={event => setValue(field.field, event.target.value)}
                    type={/secret|password|token/i.test(field.field) ? 'password' : 'text'}
                    // Credentials for someone else's API, not a sign-in. Without this the
                    // browser treats the dialog as a login form and fills in a saved one.
                    autoComplete="new-password"
                    data-1p-ignore
                    data-lpignore="true"
                    data-form-type="other"
                  />
                ))}

                {platform.id === PlatformType.BLUESKY && (
                  <Input
                    label="Service URL"
                    hint="Only for a self-hosted PDS. Defaults to https://bsky.social"
                    value={values.serviceUrl || ''}
                    onChange={event => setValue('serviceUrl', event.target.value)}
                    autoComplete="new-password"
                    data-1p-ignore
                  />
                )}
              </div>

              {guide && guide.notes.length > 0 && (
                <Alert tone="warning">
                  <div>
                    <p className="font-semibold">Worth knowing</p>
                    <ul className="mt-1.5 list-disc pl-4">
                      {guide.notes.map(note => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  </div>
                </Alert>
              )}
            </div>
          )}
        </div>

        {helpOpen && (
          <div className="mt-6 rounded-[12px] border border-border bg-surface-muted p-4 text-[13px] leading-[1.7] text-muted">
            <p>
              Quick connect fails most often because the browser is signed in to a different{' '}
              {platform.name} account, or because the account has no page or profile Soocify is
              allowed to post to. Sign in to the right one in a new tab, then try again.
            </p>
            <p className="mt-2">
              A connection can be revoked from {platform.name} at any time, and disconnecting
              here removes the stored token immediately.
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}

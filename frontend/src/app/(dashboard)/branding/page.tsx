'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Palette as PaletteIcon, Verified as VerifiedIcon } from '@/components/icons';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  Input,
  Loading,
  PageHeader,
  Switch,
  TBody,
  TD,
  TH,
  THead,
  TR,
  Table,
  Textarea,
  cn,
} from '@/components/ui';
import api from '@/services/api';

interface Branding {
  productName: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  accentColor: string | null;
  emailFromName: string | null;
  emailFromAddress: string | null;
  emailDomainVerified: boolean;
  emailFooter: string | null;
  customDomain: string | null;
  customDomainVerified: boolean;
  hidePlatformBranding: boolean;

  // The video half of the kit. Same row, because a client has one identity.
  videoLogoUrl: string | null;
  videoLogoPosition: string;
  videoLogoOpacity: number;
  videoFont: string | null;
  videoTextColor: string | null;
  videoCaptionBackground: string | null;
  videoCta: string | null;
  videoOutroEnabled: boolean;
  videoOutroSeconds: number;
}

/** Mirrors the editor's font list, which is what a render actually loads. */
const VIDEO_FONTS = [
  { key: 'sans', label: 'Sans' },
  { key: 'condensed', label: 'Condensed' },
  { key: 'display', label: 'Display' },
  { key: 'serif', label: 'Serif' },
  { key: 'script', label: 'Script' },
];

const LOGO_CORNERS = [
  { key: 'none', label: 'Off' },
  { key: 'tl', label: 'Top left' },
  { key: 'tr', label: 'Top right' },
  { key: 'bl', label: 'Bottom left' },
  { key: 'br', label: 'Bottom right' },
];

interface DnsRecord {
  type: string;
  host: string;
  value: string;
  purpose: string;
}

/** A hex colour that can be typed or picked from the OS colour picker. */
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function ColorField({
  label,
  value,
  fallback,
  onChange,
}: {
  label: string;
  value: string;
  fallback: string;
  onChange: (value: string) => void;
}) {
  // <input type="color"> only accepts a full 6-digit hex, so a half-typed or
  // empty field falls back to the placeholder colour for the swatch only.
  const swatch = HEX_RE.test(value.trim()) ? value.trim() : fallback;

  return (
    <div className="flex-1">
      <Input
        label={label}
        placeholder={fallback}
        value={value}
        onChange={event => onChange(event.target.value)}
        className="pr-11"
      />
      <input
        type="color"
        aria-label={`${label} picker`}
        value={swatch}
        onChange={event => onChange(event.target.value)}
        className="relative -mt-[34px] ml-auto mr-2.5 block h-6 w-6 cursor-pointer appearance-none rounded-full border-0 bg-transparent p-0 [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border [&::-webkit-color-swatch]:border-border"
      />
    </div>
  );
}

export default function BrandingPage() {
  const [branding, setBranding] = useState<Branding | null>(null);
  const [dns, setDns] = useState<{ customDomain: DnsRecord[]; email: DnsRecord[]; note: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [brandingRes, dnsRes] = await Promise.all([api.getBranding(), api.getBrandingDns()]);
      setBranding(brandingRes.data);
      setDns(dnsRes.data);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not load your branding');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    if (!branding) return;
    setSaving(true);
    setError(null);
    try {
      await api.updateBranding({
        productName: branding.productName || undefined,
        logoUrl: branding.logoUrl || undefined,
        primaryColor: branding.primaryColor || undefined,
        accentColor: branding.accentColor || undefined,
        emailFromName: branding.emailFromName || undefined,
        emailFromAddress: branding.emailFromAddress || undefined,
        emailFooter: branding.emailFooter || undefined,
        customDomain: branding.customDomain || undefined,
        hidePlatformBranding: branding.hidePlatformBranding,
        videoLogoUrl: branding.videoLogoUrl || undefined,
        videoLogoPosition: branding.videoLogoPosition || 'none',
        videoLogoOpacity: branding.videoLogoOpacity,
        videoFont: branding.videoFont || undefined,
        videoTextColor: branding.videoTextColor || undefined,
        videoCaptionBackground: branding.videoCaptionBackground || undefined,
        videoCta: branding.videoCta || undefined,
        videoOutroEnabled: branding.videoOutroEnabled,
        videoOutroSeconds: Number(branding.videoOutroSeconds) || 2,
      });
      setNotice('Saved');
      await load();
      setTimeout(() => setNotice(null), 4000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  const set = (patch: Partial<Branding>) => branding && setBranding({ ...branding, ...patch });

  const records = [...(dns?.customDomain || []), ...(dns?.email || [])];

  return (
    <>
      <div>
        <PageHeader
          title="Branding"
          description="What your clients see: the name on the app, and who the emails come from"
        />

        {error && (
          <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {notice && (
          <Alert tone="success" className="mb-4" onClose={() => setNotice(null)}>
            {notice}
          </Alert>
        )}

        {loading || !branding ? (
          <Loading label="Loading your branding…" />
        ) : (
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <Card className="mb-6">
                <CardBody>
                  <h2 className="mb-4 text-[16px] font-semibold text-text">Appearance</h2>

                  <div className="space-y-4">
                    <Input
                      label="Product name"
                      placeholder="Soocify"
                      value={branding.productName || ''}
                      onChange={event => set({ productName: event.target.value })}
                      hint="Shown in the app and at the foot of every email."
                    />

                    <Input
                      label="Logo URL"
                      placeholder="https://yourdomain.com/logo.png"
                      value={branding.logoUrl || ''}
                      onChange={event => set({ logoUrl: event.target.value })}
                    />

                    <div className="flex items-end gap-3">
                      <ColorField
                        label="Primary colour"
                        fallback="#1976d2"
                        value={branding.primaryColor || ''}
                        onChange={value => set({ primaryColor: value })}
                      />
                      <ColorField
                        label="Accent colour"
                        fallback="#9c27b0"
                        value={branding.accentColor || ''}
                        onChange={value => set({ accentColor: value })}
                      />
                      <div
                        className="h-9 w-14 shrink-0 rounded-[10px] border border-border"
                        style={{
                          background: `linear-gradient(135deg, ${
                            branding.primaryColor || '#1976d2'
                          }, ${branding.accentColor || '#9c27b0'})`,
                        }}
                      />
                    </div>

                    <Switch
                      checked={branding.hidePlatformBranding}
                      onChange={next => set({ hidePlatformBranding: next })}
                      label="Hide “powered by Soocify”"
                    />
                  </div>
                </CardBody>
              </Card>

              <Card>
                <CardBody>
                  <h2 className="mb-4 text-[16px] font-semibold text-text">Email</h2>

                  <div className="space-y-4">
                    <Input
                      label="From name"
                      placeholder="Your Agency"
                      value={branding.emailFromName || ''}
                      onChange={event => set({ emailFromName: event.target.value })}
                    />

                    <div>
                      <div className="flex items-end gap-2">
                        <Input
                          label="From address"
                          placeholder="hello@youragency.com"
                          value={branding.emailFromAddress || ''}
                          onChange={event => set({ emailFromAddress: event.target.value })}
                          fieldClassName="flex-1"
                        />
                        {branding.emailDomainVerified ? (
                          <Badge tone="success" className="mb-2">
                            <VerifiedIcon sx={{ fontSize: 14 }} />
                            verified
                          </Badge>
                        ) : branding.emailFromAddress ? (
                          <Badge tone="warning" className="mb-2">
                            not verified
                          </Badge>
                        ) : null}
                      </div>
                      <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
                        Until the domain is verified, email keeps going out from Soocify. Sending
                        as a domain we cannot prove you control gets the message spam-filtered —
                        and damages delivery for everyone else on the platform.
                      </p>
                    </div>

                    <Textarea
                      label="Email footer"
                      rows={2}
                      value={branding.emailFooter || ''}
                      onChange={event => set({ emailFooter: event.target.value })}
                      hint="Replaces “This is an automated message from Soocify”."
                    />

                    <div className="flex items-end gap-2 border-t border-border pt-4">
                      <Input
                        label="Custom domain"
                        placeholder="app.youragency.com"
                        value={branding.customDomain || ''}
                        onChange={event => set({ customDomain: event.target.value })}
                        fieldClassName="flex-1"
                      />
                      {branding.customDomainVerified ? (
                        <Badge tone="success" className="mb-2">
                          <VerifiedIcon sx={{ fontSize: 14 }} />
                          verified
                        </Badge>
                      ) : branding.customDomain ? (
                        <Badge tone="warning" className="mb-2">
                          awaiting DNS
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </CardBody>
              </Card>

              <Card className="mt-6">
                <CardBody>
                  <h2 className="mb-1 text-[16px] font-semibold text-text">Video</h2>
                  <p className="mb-4 text-[12px] leading-relaxed text-muted">
                    Applied when a video is rendered, not when it is uploaded. Change
                    something here and the next render is correct — nothing already
                    published is touched.
                  </p>

                  <div className="space-y-4">
                    <div>
                      <Input
                        label="Logo for video"
                        placeholder="https://… a transparent PNG"
                        value={branding.videoLogoUrl || ''}
                        onChange={event => set({ videoLogoUrl: event.target.value })}
                      />
                      <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
                        Usually not the same file as the logo above: this one sits over
                        moving footage, so it wants to be transparent and light. Left empty,
                        the main logo is used.
                      </p>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-[13px] font-medium text-text">
                        Where it sits
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {LOGO_CORNERS.map(corner => (
                          <button
                            key={corner.key}
                            type="button"
                            onClick={() => set({ videoLogoPosition: corner.key })}
                            className={cn(
                              'rounded-md border px-2.5 py-1 text-[13px] transition-colors',
                              branding.videoLogoPosition === corner.key
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'border-border text-muted hover:text-text',
                            )}
                          >
                            {corner.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-[13px] font-medium text-text">
                        Strength — {branding.videoLogoOpacity}%
                      </label>
                      <input
                        type="range"
                        min={20}
                        max={100}
                        value={branding.videoLogoOpacity}
                        onChange={event =>
                          set({ videoLogoOpacity: Number(event.target.value) })
                        }
                        className="w-full accent-primary"
                      />
                      <p className="text-[12px] leading-relaxed text-muted">
                        A bug at full strength competes with the content it is sitting on.
                      </p>
                    </div>

                    <div className="border-t border-border pt-4">
                      <label className="mb-1.5 block text-[13px] font-medium text-text">
                        Caption font
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {VIDEO_FONTS.map(font => (
                          <button
                            key={font.key}
                            type="button"
                            onClick={() => set({ videoFont: font.key })}
                            className={cn(
                              'rounded-md border px-2.5 py-1 text-[13px] transition-colors',
                              branding.videoFont === font.key
                                ? 'border-primary bg-primary/10 text-primary'
                                : 'border-border text-muted hover:text-text',
                            )}
                          >
                            {font.label}
                          </button>
                        ))}
                      </div>
                      <p className="mt-1.5 text-[12px] leading-relaxed text-muted">
                        Every caption added in the editor starts with this, so a client&apos;s
                        videos read as one set rather than five.
                      </p>
                    </div>

                    <ColorField
                      label="Caption colour"
                      value={branding.videoTextColor || ''}
                      fallback={branding.primaryColor || '#ffffff'}
                      onChange={value => set({ videoTextColor: value })}
                    />

                    <div className="border-t border-border pt-4">
                      <Input
                        label="Call to action"
                        placeholder="Book now · Link in bio"
                        value={branding.videoCta || ''}
                        onChange={event => set({ videoCta: event.target.value })}
                      />

                      <label className="mt-3 flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={branding.videoOutroEnabled}
                          onChange={event =>
                            set({ videoOutroEnabled: event.target.checked })
                          }
                          className="mt-0.5 accent-primary"
                        />
                        <span className="text-[13px] leading-relaxed text-text">
                          End every video on a card
                          <span className="mt-0.5 block text-[12px] text-muted">
                            Holds the last frame and puts the call to action on it. Offered
                            per clip in the editor — this is only the default.
                          </span>
                        </span>
                      </label>

                      {branding.videoOutroEnabled && (
                        <div className="mt-3">
                          <label className="mb-1.5 block text-[13px] font-medium text-text">
                            Card length — {Number(branding.videoOutroSeconds) || 2}s
                          </label>
                          <input
                            type="range"
                            min={1}
                            max={6}
                            step={0.5}
                            value={Number(branding.videoOutroSeconds) || 2}
                            onChange={event =>
                              set({ videoOutroSeconds: Number(event.target.value) })
                            }
                            className="w-full accent-primary"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </CardBody>
              </Card>

              <Button
                variant="primary"
                className="mt-6"
                loading={saving}
                icon={<PaletteIcon />}
                onClick={save}
              >
                Save branding
              </Button>
            </div>

            <div className="lg:col-span-5">
              <Card>
                <CardBody>
                  <h2 className="mb-2 text-[16px] font-semibold text-text">DNS</h2>

                  {records.length === 0 ? (
                    <p className="text-[13px] text-muted">
                      Add a sending address or a custom domain and the records you need appear
                      here, filled in for your organization.
                    </p>
                  ) : (
                    <>
                      <div className="overflow-x-auto">
                        <Table>
                          <THead>
                            <TR>
                              <TH>Type</TH>
                              <TH>Host</TH>
                              <TH>Value</TH>
                            </TR>
                          </THead>
                          <TBody>
                            {records.map(record => (
                              <TR key={`${record.type}-${record.host}`}>
                                <TD>{record.type}</TD>
                                <TD className="break-all font-mono text-[12px]">{record.host}</TD>
                                <TD className="break-all font-mono text-[12px]">{record.value}</TD>
                              </TR>
                            ))}
                          </TBody>
                        </Table>
                      </div>
                      <p className="mt-4 text-[12px] text-muted">{dns?.note}</p>
                    </>
                  )}
                </CardBody>
              </Card>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

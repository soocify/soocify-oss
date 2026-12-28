'use client';

import React, { useEffect, useState } from 'react';
import { AutoAwesome as SparkleIcon } from '@/components/icons';
import { Alert, Badge, Button, Input, Loading, Modal, Select, Textarea } from '@/components/ui';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import api from '@/services/api';
import toast from '@/utils/toast';
import type { AiCreditBalance } from './BuyAiCreditsModal';

export interface AccountAiTarget {
  id: string;
  accountName: string;
  platform: string;
  metadata?: Record<string, any>;
}

interface AccountAiProfileData {
  trainedAt: string | null;
  postsAnalyzed: number;
  summary: string | null;
  brandVoice: string | null;
  tone: string | null;
  audience: string | null;
  industry: string | null;
  captionStyle: string | null;
  emojiPolicy: 'none' | 'sparing' | 'liberal';
  defaultCta: string | null;
  preferredHashtags: string[];
  bannedWords: string[];
  customInstructions: string | null;
}

export function TrainAccountAiModal({
  account,
  onClose,
  aiCredits,
  onTrained,
  onOpenBuyCredits,
}: {
  account: AccountAiTarget | null;
  onClose: () => void;
  aiCredits: AiCreditBalance | null;
  onTrained?: (accountId: string, aiProfile: AccountAiProfileData, updatedCredits?: AiCreditBalance) => void;
  onOpenBuyCredits?: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [training, setTraining] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [availablePosts, setAvailablePosts] = useState(0);
  const [trainCost, setTrainCost] = useState(3);
  const [trainedAt, setTrainedAt] = useState<string | null>(null);
  const [postsAnalyzed, setPostsAnalyzed] = useState(0);
  const [summary, setSummary] = useState('');
  const [brandVoice, setBrandVoice] = useState('');
  const [tone, setTone] = useState('');
  const [audience, setAudience] = useState('');
  const [captionStyle, setCaptionStyle] = useState('');
  const [emojiPolicy, setEmojiPolicy] = useState<'none' | 'sparing' | 'liberal'>('sparing');
  const [defaultCta, setDefaultCta] = useState('');
  const [preferredHashtags, setPreferredHashtags] = useState('');
  const [bannedWords, setBannedWords] = useState('');
  const [customInstructions, setCustomInstructions] = useState('');

  const hydrate = (p: Partial<AccountAiProfileData>) => {
    setTrainedAt(p.trainedAt || null);
    setPostsAnalyzed(Number(p.postsAnalyzed || 0));
    setSummary(p.summary || '');
    setBrandVoice(p.brandVoice || '');
    setTone(p.tone || '');
    setAudience(p.audience || '');
    setCaptionStyle(p.captionStyle || '');
    setEmojiPolicy(p.emojiPolicy || 'sparing');
    setDefaultCta(p.defaultCta || '');
    setPreferredHashtags((p.preferredHashtags || []).join(', '));
    setBannedWords((p.bannedWords || []).join(', '));
    setCustomInstructions(p.customInstructions || '');
  };

  useEffect(() => {
    if (!account) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getAccountAiProfile(account.id)
      .then((res) => {
        if (cancelled) return;
        const data = res.data?.data ?? res.data;
        setAvailablePosts(Number(data?.availablePostsCount || 0));
        setTrainCost(Number(data?.trainCost || 3));
        hydrate(data?.aiProfile || {});
      })
      .catch((err: any) => {
        if (!cancelled) {
          setError(err?.response?.data?.message || 'Could not load AI profile for this account.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [account]);

  const toList = (val: string) =>
    val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  const handleTrain = async () => {
    if (!account) return;
    setTraining(true);
    setError(null);
    try {
      const res = await api.trainAccountAi(account.id, {
        notes: customInstructions.trim() || undefined,
      });
      const data = res.data?.data ?? res.data;
      if (data?.aiProfile) {
        hydrate(data.aiProfile);
        onTrained?.(account.id, data.aiProfile, data.aiCredits);
      }
      toast.success(
        `Trained ${account.accountName} (${data?.postsAnalyzed || 0} posts analyzed · ${data?.creditsUsed ?? trainCost} AI credits).`,
      );
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Training failed. Please try again.');
    } finally {
      setTraining(false);
    }
  };

  const handleSaveManual = async () => {
    if (!account) return;
    setSaving(true);
    setError(null);
    try {
      const res = await api.updateAccountAiProfile(account.id, {
        summary: summary.trim() || null,
        brandVoice: brandVoice.trim() || null,
        tone: tone.trim() || null,
        audience: audience.trim() || null,
        captionStyle: captionStyle.trim() || null,
        emojiPolicy,
        defaultCta: defaultCta.trim() || null,
        preferredHashtags: toList(preferredHashtags),
        bannedWords: toList(bannedWords),
        customInstructions: customInstructions.trim() || null,
      });
      const data = res.data?.data ?? res.data;
      if (data?.aiProfile) {
        hydrate(data.aiProfile);
        onTrained?.(account.id, data.aiProfile);
      }
      toast.success(`Saved AI voice for ${account.accountName}.`);
      onClose();
    } catch (err: any) {
      setError(err?.response?.data?.message || 'Could not save account AI settings.');
    } finally {
      setSaving(false);
    }
  };

  const insufficient =
    aiCredits && !aiCredits.unlimited && aiCredits.totalAvailable < trainCost;

  return (
    <Modal
      open={Boolean(account)}
      onClose={() => !training && !saving && onClose()}
      size="lg"
      title={
        account ? (
          <span className="flex items-center gap-2">
            <PlatformIcon
              platform={account.platform}
              sx={{ fontSize: 18, color: getPlatformColor(account.platform) }}
            />
            <span>Train AI · {account.accountName}</span>
            <Badge tone={trainedAt ? 'success' : 'neutral'}>
              {trainedAt ? 'Trained' : 'Untrained'}
            </Badge>
          </span>
        ) : undefined
      }
      footer={
        <>
          <Button onClick={onClose} disabled={training || saving}>
            Close
          </Button>
          <Button variant="primary" loading={saving} disabled={training || loading} onClick={handleSaveManual}>
            Save voice
          </Button>
        </>
      }
    >
      {loading ? (
        <Loading label="Loading account AI profile…" />
      ) : (
        <div className="space-y-4">
          {/* Auto-train card */}
          <div className="rounded-xl border border-brand/30 bg-brand/5 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-text">
                  Learn this {account ? getPlatformName(account.platform) : ''} account&apos;s unique style
                </p>
                <p className="mt-0.5 text-xs text-text-muted">
                  Reads this channel&apos;s past posts ({availablePosts} synced), visuals, and your
                  organization/client history so AI writes differently for this account.
                  {trainedAt && (
                    <> Last trained {new Date(trainedAt).toLocaleDateString()} ({postsAnalyzed} posts).</>
                  )}
                </p>
              </div>
              <Button
                variant="primary"
                size="sm"
                icon={<SparkleIcon fontSize="small" />}
                loading={training}
                disabled={saving || Boolean(insufficient)}
                onClick={handleTrain}
              >
                {trainedAt ? `Retrain (${trainCost} AI credits)` : `Train now (${trainCost} AI credits)`}
              </Button>
            </div>

            {insufficient && (
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg bg-surface p-2.5 text-xs text-warning">
                <span>
                  Needs {trainCost} AI credits (you have {aiCredits?.totalAvailable ?? 0}).
                </span>
                {onOpenBuyCredits && (
                  <button
                    type="button"
                    onClick={onOpenBuyCredits}
                    className="font-semibold text-brand hover:underline"
                  >
                    Buy AI credits
                  </button>
                )}
              </div>
            )}
          </div>

          {error && (
            <Alert tone="danger" onClose={() => setError(null)}>
              {error}
            </Alert>
          )}

          {summary && (
            <div className="rounded-xl border border-border bg-surface-muted/40 p-3 text-xs text-text-muted">
              <span className="font-semibold text-text">Learned summary: </span>
              {summary}
            </div>
          )}

          <Textarea
            label="Custom training instructions (optional)"
            rows={2}
            value={customInstructions}
            onChange={(e) => setCustomInstructions(e.target.value)}
            placeholder="e.g. Write witty Nepali + English captions for wedding reels, always end with a question"
          />

          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Brand voice"
              value={brandVoice}
              onChange={(e) => setBrandVoice(e.target.value)}
              placeholder="Warm, direct, conversational"
            />
            <Input
              label="Tone"
              value={tone}
              onChange={(e) => setTone(e.target.value)}
              placeholder="Playful, relatable, authentic"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Target audience"
              value={audience}
              onChange={(e) => setAudience(e.target.value)}
              placeholder="Engaged couples and wedding planners in Nepal"
            />
            <Select
              label="Emoji style"
              value={emojiPolicy}
              onChange={(e) => setEmojiPolicy(e.target.value as 'none' | 'sparing' | 'liberal')}
            >
              <option value="none">No emojis</option>
              <option value="sparing">Sparing (1–2 emojis)</option>
              <option value="liberal">Expressive / liberal</option>
            </Select>
          </div>

          <Input
            label="Caption structure / style"
            value={captionStyle}
            onChange={(e) => setCaptionStyle(e.target.value)}
            placeholder="Short 1-line hook, 2 story lines, engagement question"
          />

          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Preferred hashtags (comma separated)"
              value={preferredHashtags}
              onChange={(e) => setPreferredHashtags(e.target.value)}
              placeholder="NepaliWedding, TheNimto, WeddingNepal"
            />
            <Input
              label="Default CTA (optional)"
              value={defaultCta}
              onChange={(e) => setDefaultCta(e.target.value)}
              placeholder="Find venues & vendors at thenimto.com"
            />
          </div>

          <Input
            label="Words / phrases to avoid (comma separated)"
            value={bannedWords}
            onChange={(e) => setBannedWords(e.target.value)}
            placeholder="cheap, delve, game-changer"
          />
        </div>
      )}
    </Modal>
  );
}

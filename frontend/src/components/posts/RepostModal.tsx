'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle as CheckIcon,
  Repeat as RepeatIcon,
  Schedule as ScheduleIcon,
  Send as SendIcon,
  EditOutlined as EditIcon,
  PlayCircleOutline as PlayIcon,
} from '@/components/icons';
import { Alert, Avatar, Badge, Button, Input, Modal, Textarea, cn } from '@/components/ui';
import api from '@/services/api';
import toast from '@/utils/toast';
import { useSocialAccounts } from '@/hooks/useQueries';
import { useCanPublish } from '@/hooks/useCanPublish';
import { useNeedsApproval } from '@/hooks/useNeedsApproval';
import { usePublishNotifications } from '@/contexts/PublishNotificationsContext';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import { platformSupportsContentType } from '@/config/platformSupport';
import { ContentType } from '@/types/post';
import { postTitle } from '@/utils/postTitle';
import { PinterestBoardSelector } from '@/components/post/PinterestBoardSelector';

export interface RepostModalProps {
  open: boolean;
  post: any | null;
  onClose: () => void;
  onSuccess?: (result: { postId: string; mode: 'now' | 'schedule' | 'draft' }) => void;
}

const VIDEO_EXT = /\.(mp4|mov|m4v|webm|avi)(\?|#|$)/i;

function inferContentType(post: any): ContentType {
  if (post?.contentType && Object.values(ContentType).includes(post.contentType)) {
    return post.contentType as ContentType;
  }
  const urls: string[] = post?.mediaUrls || [];
  if (urls.length > 1) return ContentType.CAROUSEL;
  if (urls.length === 1) {
    return VIDEO_EXT.test(urls[0]) ? ContentType.VIDEO : ContentType.IMAGE;
  }
  return ContentType.TEXT;
}

function defaultScheduleValue(): string {
  const date = new Date(Date.now() + 60 * 60 * 1000);
  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function RepostModal({ open, post, onClose, onSuccess }: RepostModalProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const canPublish = useCanPublish();
  const needsApproval = useNeedsApproval();
  const { trackBackgroundPublish } = usePublishNotifications();
  const { data: rawAccounts = [], isLoading: loadingAccounts } = useSocialAccounts();

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [pinterestBoardId, setPinterestBoardId] = useState('');
  const [mode, setMode] = useState<'now' | 'schedule' | 'draft'>('now');
  const [scheduledFor, setScheduledFor] = useState('');
  const [editingCaption, setEditingCaption] = useState(false);
  const [caption, setCaption] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveContentType = useMemo(() => inferContentType(post), [post]);

  const alreadyPublishedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const pp of post?.platforms || []) {
      if (pp?.publishStatus === 'published' && pp?.socialAccountId) {
        ids.add(pp.socialAccountId);
      }
    }
    return ids;
  }, [post]);

  const accounts = useMemo(() => {
    const active = (rawAccounts as any[]).filter(
      (acc) => acc && acc.isActive !== false && !acc.isOverPlanLimit,
    );
    if (post?.clientId) {
      const clientAccounts = active.filter((acc) => acc.clientId === post.clientId);
      if (clientAccounts.length > 0) return clientAccounts;
    }
    return active;
  }, [rawAccounts, post?.clientId]);

  const compatibleAccounts = useMemo(
    () => accounts.filter((acc) => platformSupportsContentType(acc.platform, effectiveContentType)),
    [accounts, effectiveContentType],
  );

  const unpostedCompatibleIds = useMemo(
    () => compatibleAccounts.filter((acc) => !alreadyPublishedIds.has(acc.id)).map((acc) => acc.id),
    [compatibleAccounts, alreadyPublishedIds],
  );

  const selectedPinterestAccount = useMemo(
    () =>
      accounts.find(
        (acc) => selectedIds.includes(acc.id) && acc.platform === 'pinterest',
      ) || null,
    [accounts, selectedIds],
  );

  // Reset form state whenever the modal opens for a post.
  useEffect(() => {
    if (!open || !post) return;
    setError(null);
    setSubmitting(false);
    setEditingCaption(false);
    setCaption(post.content || '');
    setPinterestBoardId(post.metadata?.pinterestBoardId || '');
    setMode(canPublish ? 'now' : 'draft');
    setScheduledFor(defaultScheduleValue());

    // Pre-select compatible unposted accounts first if any exist; otherwise pre-select
    // the compatible accounts from the original post so reposting is one click away.
    const compatibleIdSet = new Set(compatibleAccounts.map((a) => a.id));
    if (unpostedCompatibleIds.length > 0 && alreadyPublishedIds.size > 0) {
      setSelectedIds(unpostedCompatibleIds);
    } else {
      const originalIds = (post.platforms || [])
        .map((pp: any) => pp.socialAccountId || pp.socialAccount?.id)
        .filter((id: string | undefined): id is string => Boolean(id && compatibleIdSet.has(id)));
      setSelectedIds(
        originalIds.length > 0
          ? Array.from(new Set(originalIds))
          : compatibleAccounts.map((a) => a.id),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, post?.id]);

  if (!post) return null;

  const toggleAccount = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSubmit = async () => {
    if (selectedIds.length === 0) {
      setError('Select at least one social media account to repost to.');
      return;
    }

    if (mode === 'schedule') {
      if (!scheduledFor) {
        setError('Choose a date and time to schedule this repost.');
        return;
      }
      const parsed = new Date(scheduledFor);
      if (isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        setError('Scheduled time must be in the future.');
        return;
      }
    }

    setSubmitting(true);
    setError(null);

    try {
      const payload: {
        socialAccountIds: string[];
        mode: 'now' | 'schedule' | 'draft';
        scheduledFor?: string;
        timezone?: string;
        content?: string;
        pinterestBoardId?: string;
      } = {
        socialAccountIds: selectedIds,
        mode,
      };

      if (selectedPinterestAccount && pinterestBoardId) {
        payload.pinterestBoardId = pinterestBoardId;
      }

      if (mode === 'schedule' && scheduledFor) {
        payload.scheduledFor = new Date(scheduledFor).toISOString();
        payload.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      }

      if (editingCaption && caption !== (post.content || '')) {
        payload.content = caption;
      }

      const response = await api.repostPost(post.id, payload, { background: mode === 'now' });
      const data = response.data || {};
      const newPostId: string = data.postId || data.post?.id || post.id;

      queryClient.invalidateQueries({ queryKey: ['posts'] });

      if (data.queued) {
        trackBackgroundPublish({
          postId: newPostId,
          postTitle:
            postTitle(post.title) ||
            (editingCaption ? caption : post.content || '').slice(0, 60) ||
            'Repost',
          channels: data.channels || [],
        });
      } else if (data.submittedForApproval) {
        toast.info('Repost submitted for approval.');
      } else if (mode === 'schedule') {
        toast.success(
          `Repost scheduled for ${new Date(scheduledFor).toLocaleString([], {
            dateStyle: 'medium',
            timeStyle: 'short',
          })}.`,
        );
      } else if (mode === 'draft') {
        toast.success('Repost saved as draft.');
      } else {
        toast.success('Repost published.');
      }

      onClose();
      onSuccess?.({ postId: newPostId, mode });

      if (mode === 'draft' && newPostId) {
        router.push(`/posts/${newPostId}/edit`);
      }
    } catch (err: any) {
      const msg = err.response?.data?.message || 'Failed to repost';
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const firstMedia: string | undefined = post.mediaUrls?.[0];
  const isFirstMediaVideo =
    firstMedia && (VIDEO_EXT.test(firstMedia) || ['video', 'reel'].includes(effectiveContentType));

  const primaryLabel =
    mode === 'draft'
      ? 'Save draft & edit'
      : mode === 'schedule'
        ? needsApproval
          ? 'Submit scheduled repost'
          : `Schedule to ${selectedIds.length || ''} ${selectedIds.length === 1 ? 'account' : 'accounts'}`
        : needsApproval
          ? 'Submit for approval'
          : `Repost to ${selectedIds.length || ''} ${selectedIds.length === 1 ? 'account' : 'accounts'}`;

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      size="md"
      title="Repost to social media"
      footer={
        <>
          <Button onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            loading={submitting}
            disabled={selectedIds.length === 0 || (mode !== 'draft' && !canPublish)}
            icon={
              mode === 'schedule' ? (
                <ScheduleIcon sx={{ fontSize: 16 }} />
              ) : mode === 'draft' ? (
                <EditIcon sx={{ fontSize: 16 }} />
              ) : (
                <RepeatIcon sx={{ fontSize: 16 }} />
              )
            }
          >
            {primaryLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && (
          <Alert tone="danger" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {/* Compact preview of the post being reposted */}
        <div className="flex items-start gap-3 rounded-xl border border-border bg-surface-muted/50 p-3">
          {firstMedia && (
            <div className="relative size-14 shrink-0 overflow-hidden rounded-lg border border-border bg-black/40">
              {isFirstMediaVideo ? (
                <>
                  <video src={firstMedia} muted className="size-full object-cover" />
                  <span className="absolute inset-0 flex items-center justify-center bg-black/30 text-white">
                    <PlayIcon sx={{ fontSize: 20 }} />
                  </span>
                </>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={firstMedia} alt="" className="size-full object-cover" />
              )}
            </div>
          )}
          <div className="min-w-0 flex-1">
            {postTitle(post.title) && (
              <p className="truncate text-xs font-semibold text-text">{postTitle(post.title)}</p>
            )}
            <p className="line-clamp-2 text-xs text-muted">
              {post.content || 'No caption'}
            </p>
            <button
              type="button"
              onClick={() => setEditingCaption((v) => !v)}
              className="mt-1.5 text-[11px] font-medium text-accent hover:underline"
            >
              {editingCaption ? 'Use original caption' : 'Edit caption for this repost'}
            </button>
          </div>
        </div>

        {editingCaption && (
          <Textarea
            label="Caption"
            rows={3}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder="Write a new caption for this repost…"
          />
        )}

        {/* Social media channel selector */}
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-text">
              Select social media accounts ({selectedIds.length} selected)
            </p>
            <div className="flex items-center gap-2 text-[11px]">
              {compatibleAccounts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds(compatibleAccounts.map((a) => a.id))}
                  className="font-medium text-accent hover:underline"
                >
                  Select all
                </button>
              )}
              {unpostedCompatibleIds.length > 0 &&
                unpostedCompatibleIds.length < compatibleAccounts.length && (
                  <button
                    type="button"
                    onClick={() => setSelectedIds(unpostedCompatibleIds)}
                    className="font-medium text-muted hover:text-text"
                  >
                    Unposted only
                  </button>
                )}
              {selectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="font-medium text-muted hover:text-text"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {loadingAccounts ? (
            <p className="py-4 text-center text-xs text-muted">Loading connected accounts…</p>
          ) : accounts.length === 0 ? (
            <Alert tone="warning">
              No active social accounts connected. Connect a channel first in Social Accounts.
            </Alert>
          ) : (
            <div className="max-h-60 space-y-1.5 overflow-y-auto pr-0.5">
              {accounts.map((account) => {
                const supported = platformSupportsContentType(
                  account.platform,
                  effectiveContentType,
                );
                const selected = selectedIds.includes(account.id);
                const alreadyPosted = alreadyPublishedIds.has(account.id);

                return (
                  <button
                    key={account.id}
                    type="button"
                    disabled={!supported}
                    onClick={() => supported && toggleAccount(account.id)}
                    className={cn(
                      'flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors',
                      !supported && 'cursor-not-allowed opacity-45',
                      supported && selected
                        ? 'border-accent bg-accent-soft/60'
                        : 'border-border bg-surface hover:bg-surface-muted/60',
                    )}
                  >
                    <span className="relative shrink-0">
                      <Avatar
                        src={account.profileImageUrl}
                        name={account.accountName || getPlatformName(account.platform)}
                        size={32}
                      />
                      <span className="absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full border border-surface bg-surface">
                        <PlatformIcon
                          platform={account.platform}
                          sx={{ fontSize: 11, color: getPlatformColor(account.platform) }}
                        />
                      </span>
                    </span>

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-text">
                        {account.accountName || getPlatformName(account.platform)}
                      </p>
                      <p className="text-[11px] text-muted">
                        {getPlatformName(account.platform)}
                        {!supported && ` · Does not support ${effectiveContentType}`}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {alreadyPosted && (
                        <Badge tone="neutral">Already posted</Badge>
                      )}
                      <span
                        className={cn(
                          'flex size-5 items-center justify-center rounded-full border transition-colors',
                          selected
                            ? 'border-accent bg-accent text-accent-text'
                            : 'border-border-strong bg-transparent text-transparent',
                        )}
                      >
                        <CheckIcon sx={{ fontSize: 14 }} />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Pinterest board picker when a Pinterest account is selected */}
        {selectedPinterestAccount && (
          <PinterestBoardSelector
            accountId={selectedPinterestAccount.id}
            accountName={selectedPinterestAccount.accountName}
            value={pinterestBoardId}
            onChange={setPinterestBoardId}
            cachedBoards={selectedPinterestAccount.metadata?.boards}
            defaultBoardId={selectedPinterestAccount.metadata?.defaultBoardId}
            className=""
          />
        )}

        {/* Publish now vs Schedule vs Save as draft */}
        <div>
          <p className="mb-2 text-xs font-semibold text-text">When should this go out?</p>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'now', label: 'Publish now', Icon: SendIcon, disabled: !canPublish },
                { id: 'schedule', label: 'Schedule', Icon: ScheduleIcon, disabled: !canPublish },
                { id: 'draft', label: 'Save draft', Icon: EditIcon, disabled: false },
              ] as const
            ).map(({ id, label, Icon, disabled }) => (
              <button
                key={id}
                type="button"
                disabled={disabled}
                onClick={() => setMode(id)}
                className={cn(
                  'flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors',
                  disabled && 'cursor-not-allowed opacity-45',
                  mode === id
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-border bg-surface text-muted hover:text-text',
                )}
              >
                <Icon sx={{ fontSize: 15 }} />
                {label}
              </button>
            ))}
          </div>

          {mode === 'schedule' && (
            <div className="mt-3">
              <Input
                type="datetime-local"
                label="Publish date & time"
                value={scheduledFor}
                onChange={(e) => setScheduledFor(e.target.value)}
              />
            </div>
          )}

          {mode === 'now' && !needsApproval && (
            <p className="mt-2 text-[11px] text-muted">
              Runs in the background — each selected channel notifies you as soon as it posts.
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}

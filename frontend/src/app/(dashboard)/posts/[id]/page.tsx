'use client';

import { postTitle } from '@/utils/postTitle';
import React, { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { Alert, Avatar, Badge, Button, IconButton, Loading, Spinner } from '@/components/ui';
import {
  ArrowBack as ArrowBackIcon,
  EditOutlined as EditIcon,
  OpenInNew as OpenInNewIcon,
  Close as CloseIcon,
  BrokenImage as BrokenImageIcon,
  PlayCircleOutline as PlayIcon,
  VisibilityOutlined as ImpressionsIcon,
  GroupsOutlined as ReachIcon,
  FavoriteBorderOutlined as LikesIcon,
  ChatBubbleOutlineOutlined as CommentsIcon,
  ShareOutlined as SharesIcon,
  PlayArrowOutlined as ViewsIcon,
  Refresh as RetryIcon,
  Repeat as RepeatIcon,
} from '@/components/icons';
import { format } from 'date-fns';
import api from '@/services/api';
import { usePermissions } from '@/hooks/usePermissions';
import { usePublishNotifications } from '@/contexts/PublishNotificationsContext';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import { RepostModal } from '@/components/posts/RepostModal';
import { EditPublishedModal } from '@/components/posts/EditPublishedModal';

// Platform video sources (Facebook's media.source, Instagram's media_url) are plain
// files, so the extension is the reliable signal. Posts whose only media is a video
// but whose URL is extensionless fall back to the post's own contentType.
const VIDEO_EXTENSION = /\.(mp4|mov|m4v|webm|avi)(\?|$)/i;
const IMAGE_EXTENSION = /\.(jpe?g|png|gif|webp|avif|bmp|svg)(\?|$)/i;

/** Badge tone per post status. */
const statusTone = (status: string) => {
  switch (status?.toLowerCase()) {
    case 'published':
      return 'success' as const;
    case 'partially_published':
    case 'pending_approval':
      return 'warning' as const;
    case 'failed':
      return 'danger' as const;
    case 'scheduled':
    case 'approved':
      return 'info' as const;
    default:
      return 'neutral' as const;
  }
};

const formatNumber = (value?: number) =>
  typeof value === 'number' ? value.toLocaleString() : '—';

const formatDate = (iso?: string | null) =>
  iso ? format(new Date(iso), 'MMM d, yyyy · h:mm a') : null;

/** The measures shown, in reading order. */
const METRICS = [
  { key: 'impressions', label: 'Impressions', Icon: ImpressionsIcon },
  { key: 'reach', label: 'Reach', Icon: ReachIcon },
  { key: 'likes', label: 'Likes', Icon: LikesIcon },
  { key: 'comments', label: 'Comments', Icon: CommentsIcon },
  { key: 'shares', label: 'Shares', Icon: SharesIcon },
  { key: 'videoViews', label: 'Video views', Icon: ViewsIcon },
] as const;

/**
 * One measure summed across channels. Undefined when no channel reports it, so the
 * tile says "—" rather than claiming a zero nobody measured.
 */
const total = (platforms: any[], key: string): number | undefined => {
  const values = platforms
    .map((p) => p.analytics?.[key])
    .filter((v): v is number => typeof v === 'number');
  return values.length ? values.reduce((a, b) => a + b, 0) : undefined;
};

/** A titled panel for the right-hand column. */
function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-border bg-surface">
      <h2 className="border-b border-border px-5 py-3.5 text-[15px] font-semibold text-text">
        {title}
      </h2>
      {children}
    </section>
  );
}

export default function PostDetailPage() {
  const params = useParams();
  const router = useRouter();
  // What this role may do: shown once permissions are known. A Viewer only reads.
  const { can: may } = usePermissions();
  const { trackBackgroundPublish, lastUpdate } = usePublishNotifications();
  const postId = params?.id as string;

  const [post, setPost] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryNotice, setRetryNotice] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [repostOpen, setRepostOpen] = useState(false);
  const [editLiveOpen, setEditLiveOpen] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  // Signed CDN links expire; a placeholder says so instead of a broken-image icon.
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({});
  const markFailed = (url: string) => setFailedUrls((prev) => ({ ...prev, [url]: true }));

  useEffect(() => {
    if (postId) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postId]);

  // Refresh channel statuses live as background publish updates arrive for this post.
  useEffect(() => {
    if (!postId || !lastUpdate || lastUpdate.postId !== postId) return;
    api
      .getPost(postId)
      .then((res) => setPost(res.data))
      .catch(() => {});
  }, [postId, lastUpdate]);

  const load = async () => {
    try {
      setLoading(true);
      const res = await api.getPost(postId);
      setPost(res.data);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to load post');
    } finally {
      setLoading(false);
    }
  };

  const handleRetry = async (postPlatformId?: string) => {
    const key = postPlatformId || 'all';
    setRetryingId(key);
    setRetryNotice(null);
    try {
      const res = postPlatformId
        ? await api.retryFailedPlatform(postId, postPlatformId, { background: true })
        : await api.retryFailedPlatforms(postId, { background: true });
      const data = res.data;
      if (data?.post) {
        setPost(data.post);
      } else {
        await load();
      }
      if (data?.queued) {
        trackBackgroundPublish({
          postId,
          postTitle: post?.title || post?.content?.slice(0, 60) || 'Post',
          channels: data.channels || [],
        });
        return;
      }
      const failed = data?.failed ?? 0;
      const succeeded = data?.success ?? 0;
      if (failed > 0) {
        const reasons = (data?.results || [])
          .filter((r: any) => !r.success)
          .map((r: any) => `${getPlatformName(r.platform)}: ${r.error || 'Publishing failed'}`)
          .join(' · ');
        setRetryNotice({
          tone: 'danger',
          text:
            succeeded > 0
              ? `Published to ${succeeded} platform(s), but ${failed} still failed: ${reasons}`
              : reasons || 'Retry failed. Please check the channel error below.',
        });
      } else {
        setRetryNotice({
          tone: 'success',
          text:
            succeeded > 1
              ? `Published to all ${succeeded} retried platforms.`
              : 'Published successfully.',
        });
      }
    } catch (err: any) {
      setRetryNotice({
        tone: 'danger',
        text: err.response?.data?.message || 'Failed to retry publishing',
      });
    } finally {
      setRetryingId(null);
    }
  };

  const mediaUrls: string[] = post?.mediaUrls || [];
  const thumbnailUrl: string | undefined = post?.metadata?.thumbnailUrl;

  const isVideo = (url: string) => {
    if (VIDEO_EXTENSION.test(url)) return true;
    if (IMAGE_EXTENSION.test(url)) return false;
    // Extensionless URL: trust the post's type, but only when there is nothing
    // else in the post that could be the video instead.
    return mediaUrls.length === 1 && ['video', 'reel'].includes(post?.contentType);
  };

  const renderMedia = (url: string, index: number) => {
    if (failedUrls[url]) {
      return (
        <div
          key={url}
          className="flex h-64 w-full flex-col items-center justify-center gap-1 rounded-xl bg-surface-sunken text-text-subtle"
        >
          <BrokenImageIcon />
          <span className="text-xs">Media unavailable</span>
        </div>
      );
    }

    if (isVideo(url)) {
      return (
        <video
          key={url}
          src={url}
          poster={thumbnailUrl}
          controls
          preload="metadata"
          onError={() => markFailed(url)}
          className="block max-h-[600px] w-full rounded-xl bg-black"
        />
      );
    }

    return (
      <img
        key={url}
        src={url}
        alt={`Post media ${index + 1}`}
        loading="lazy"
        onClick={() => setLightboxUrl(url)}
        onError={() => markFailed(url)}
        className="block max-h-[600px] w-full cursor-zoom-in rounded-xl bg-surface-sunken object-contain"
      />
    );
  };

  if (loading) {
    return (
      <>
        <Loading label="Loading post…" />
      </>
    );
  }

  if (error || !post) {
    return (
      <>
        <div className="mx-auto w-full max-w-3xl px-4 py-6">
          <Button variant="ghost" onClick={() => router.push('/posts')} className="mb-4">
            <ArrowBackIcon fontSize="small" />
            Back to posts
          </Button>
          <Alert tone="danger">{error || 'Post not found'}</Alert>
        </div>
      </>
    );
  }

  const platforms: any[] = post.platforms || [];
  // The account the post is shown as: the first channel it went to.
  const lead = platforms[0]?.socialAccount;
  const author = post.createdBy ? `${post.createdBy.firstName} ${post.createdBy.lastName}` : null;
  const when = formatDate(post.publishedAt || post.createdAt);
  // Video views only mean something for a video; elsewhere it is a column of dashes.
  // The server refuses edits once a post has gone out, so the option is not offered.
  const editable =
    !['published', 'partially_published'].includes(post.status) && may('posts', 'update');
  const canRetry = may('posts', 'publish') || may('posts', 'write');
  const failedPlatforms = platforms.filter(
    (p: any) => p.publishStatus === 'failed' && p.isEnabled !== false && p.socialAccount,
  );
  const metrics = METRICS.filter(
    (m) => m.key !== 'videoViews' || ['video', 'reel'].includes(post.contentType),
  );

  return (
    <>
      <div className="mx-auto w-full max-w-6xl px-4 py-6">
        <Link
          href="/posts"
          className="mb-3 inline-flex items-center gap-1 text-sm text-text-muted no-underline hover:text-text"
        >
          <ArrowBackIcon sx={{ fontSize: 16 }} />
          Posts
        </Link>

        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <Badge tone={statusTone(post.status)} className="capitalize">
                {(post.status || '').replace('_', ' ')}
              </Badge>
              {post.contentType && (
                <Badge className="capitalize">
                  {['video', 'reel'].includes(post.contentType) && (
                    <PlayIcon style={{ fontSize: 12 }} />
                  )}
                  {post.contentType}
                </Badge>
              )}
              {post.client && <Badge>{post.client.name}</Badge>}
            </div>
            <h1 className="truncate text-[22px] font-semibold tracking-tight text-text">
              {postTitle(post.title) || post.content?.slice(0, 60) || 'Post'}
            </h1>
            <p className="mt-1 text-sm text-text-muted">
              {when}
              {author && ` · by ${author}`}
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            {canRetry && failedPlatforms.length > 0 && (
              <Button
                variant={editable ? 'secondary' : 'primary'}
                loading={retryingId === 'all'}
                disabled={retryingId !== null}
                onClick={() => handleRetry()}
                icon={<RetryIcon sx={{ fontSize: 16 }} />}
              >
                {failedPlatforms.length === 1
                  ? `Retry ${getPlatformName(failedPlatforms[0].socialAccount?.platform)}`
                  : `Retry failed (${failedPlatforms.length})`}
              </Button>
            )}
            {may('posts', 'update') && (post.platforms || []).some((p: any) => p.publishStatus === 'published') && (
              <Button variant="secondary" onClick={() => setEditLiveOpen(true)} icon={<EditIcon sx={{ fontSize: 16 }} />}>
                Edit live post
              </Button>
            )}
            {may('posts', 'write') && (
              <Button
                variant="secondary"
                onClick={() => setRepostOpen(true)}
                icon={<RepeatIcon sx={{ fontSize: 16 }} />}
              >
                Repost
              </Button>
            )}
            {post.linkUrl && (
              <Button
                onClick={() => window.open(post.linkUrl!, '_blank', 'noopener,noreferrer')}
                icon={<OpenInNewIcon sx={{ fontSize: 16 }} />}
              >
                View original
              </Button>
            )}
            {editable && (
              <Button
                variant="primary"
                onClick={() => router.push(`/posts/${postId}/edit`)}
                icon={<EditIcon sx={{ fontSize: 16 }} />}
              >
                Edit post
              </Button>
            )}
          </div>
        </div>

        {retryNotice && (
          <div className="mb-4">
            <Alert tone={retryNotice.tone} onClose={() => setRetryNotice(null)}>
              {retryNotice.text}
            </Alert>
          </div>
        )}

        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          {/* The post as it reads on the channel: account, then words, then media. */}
          <article className="overflow-hidden rounded-2xl border border-border bg-surface">
            <div className="flex items-center gap-3 px-5 py-4">
              <span className="relative">
                <Avatar src={lead?.profileImageUrl} name={lead?.accountName || 'Soocify'} size={40} />
                {lead?.platform && (
                  <span className="absolute -bottom-0.5 -right-0.5 flex size-[18px] items-center justify-center rounded-full border-2 border-surface bg-surface">
                    <PlatformIcon platform={lead.platform} sx={{ fontSize: 12, color: getPlatformColor(lead.platform) }} />
                  </span>
                )}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-text">
                  {lead?.accountName || 'Not linked to a channel'}
                </p>
                <p className="text-xs text-text-subtle">{when}</p>
              </div>
            </div>

            {post.content && (
              <p className="whitespace-pre-wrap px-5 pb-4 text-[15px] leading-relaxed text-text">
                {post.content}
              </p>
            )}

            {mediaUrls.length > 0 && (
              <div className="space-y-2 px-2 pb-2">{mediaUrls.map(renderMedia)}</div>
            )}

            {mediaUrls.length === 0 && !post.content && (
              <p className="px-5 pb-5 text-sm text-text-muted">This post has no content or media.</p>
            )}
          </article>

          <div className="space-y-6">
            <Panel title="Performance">
              <div className="grid grid-cols-2">
                {metrics.map(({ key, label, Icon }, i) => (
                  <div
                    key={key}
                    // An odd last tile takes the whole row rather than leaving a hole.
                    className={`border-border px-5 py-4 ${i % 2 ? 'border-l' : ''} ${i > 1 ? 'border-t' : ''} ${
                      i === metrics.length - 1 && i % 2 === 0 ? 'col-span-2' : ''
                    }`}
                  >
                    <p className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
                      <Icon sx={{ fontSize: 15 }} className="text-brand" />
                      {label}
                    </p>
                    <p className="mt-1.5 text-xl font-semibold tabular-nums text-text">
                      {formatNumber(total(platforms, key))}
                    </p>
                  </div>
                ))}
              </div>
            </Panel>

            {platforms.length > 0 && (
              <Panel title={platforms.length === 1 ? 'Channel' : `Channels (${platforms.length})`}>
                <div className="divide-y divide-border">
                  {platforms.map((platform: any) => {
                    const account = platform.socialAccount;
                    const failed = platform.publishStatus === 'failed';
                    const isChannelPublishing = platform.publishStatus === 'publishing';
                    return (
                      <div key={platform.id} className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-muted">
                            <PlatformIcon
                              platform={account?.platform}
                              sx={{ fontSize: 16, color: getPlatformColor(account?.platform) }}
                            />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-text">
                              {account?.accountName || getPlatformName(account?.platform) || '—'}
                            </p>
                            <p className="text-xs text-text-subtle">
                              {getPlatformName(account?.platform)}
                              {platform.publishStatus &&
                                ` · ${platform.publishStatus.charAt(0).toUpperCase()}${platform.publishStatus.slice(1)}`}
                            </p>
                          </div>
                          {isChannelPublishing && (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-accent">
                              <Spinner className="size-3.5" />
                              Publishing…
                            </span>
                          )}
                          {platform.publishedUrl && (
                            <a
                              href={platform.publishedUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-xs font-medium text-brand no-underline hover:underline"
                            >
                              View
                              <OpenInNewIcon sx={{ fontSize: 13 }} />
                            </a>
                          )}
                          {failed && canRetry && account && (
                            <Button
                              size="sm"
                              variant="secondary"
                              loading={retryingId === platform.id}
                              disabled={retryingId !== null}
                              onClick={() => handleRetry(platform.id)}
                              icon={<RetryIcon sx={{ fontSize: 14 }} />}
                            >
                              Retry
                            </Button>
                          )}
                        </div>
                        {failed && platform.errorMessage && (
                          <p className="mt-2 rounded-lg bg-danger-surface px-3 py-2 text-xs text-danger">
                            {platform.errorMessage}
                          </p>
                        )}
                        {/* Per channel only when there is more than one; with one, the
                            panel above already is this channel's figures. */}
                        {platforms.length > 1 && (
                          <p className="mt-2 flex gap-4 pl-11 text-xs text-text-muted tabular-nums">
                            <span>{formatNumber(platform.analytics?.reach)} reach</span>
                            <span>{formatNumber(platform.analytics?.likes)} likes</span>
                            <span>{formatNumber(platform.analytics?.comments)} comments</span>
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </Panel>
            )}
          </div>
        </div>
      </div>

      <EditPublishedModal
        open={editLiveOpen}
        postId={postId as string}
        onClose={() => setEditLiveOpen(false)}
        onSaved={() => load()}
      />

      <RepostModal
        open={repostOpen}
        post={post}
        onClose={() => setRepostOpen(false)}
        onSuccess={({ postId: newPostId, mode }) => {
          if (mode === 'now' && newPostId && newPostId !== postId) {
            router.push(`/posts/${newPostId}`);
          }
        }}
      />

      {/* Lightbox. A plain overlay rather than a dialog: the image is the whole
          content, so a titled panel around it only takes room from it. */}
      {lightboxUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4">
          <button
            type="button"
            aria-label="Close image"
            className="absolute inset-0"
            onClick={() => setLightboxUrl(null)}
          />
          <IconButton
            label="Close image"
            onClick={() => setLightboxUrl(null)}
            className="absolute right-4 top-4 z-10 text-white"
          >
            <CloseIcon />
          </IconButton>
          <img
            src={lightboxUrl}
            alt="Post media"
            className="relative max-h-[85vh] max-w-full object-contain"
          />
        </div>
      )}
    </>
  );
}

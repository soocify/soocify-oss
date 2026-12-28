'use client';

import React, { useState, useEffect } from 'react';
import { ORG_CHANGED_EVENT } from '@/lib/liveQueries';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  EmptyState,
  IconButton,
  Input,
  Loading,
  Modal,
  PageHeader,
  Checkbox,
  Spinner,
  Textarea,
} from '@/components/ui';
import {
  ArrowBack as ArrowBackIcon,
  CheckCircle as ApproveIcon,
  Cancel as RejectIcon,
  AccessTime as ClockIcon,
  PlayCircleFilled as PlayIcon,
  TextFields as TextPostIcon,
} from '@/components/icons';
import { useRouter } from 'next/navigation';
import api from '@/services/api';
import { usePermissions } from '@/hooks/usePermissions';
import { usePublishNotifications } from '@/contexts/PublishNotificationsContext';
import { Post } from '@/types/post';
import { format } from 'date-fns';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';

/** A title worth showing: the scheduling route fills in "Untitled Post" when there is none. */
const realTitle = (title?: string | null) =>
  title && title.trim() && title.trim().toLowerCase() !== 'untitled post' ? title.trim() : null;

const isVideoUrl = (url: string) => /\.(mp4|mov|m4v|webm)(\?|#|$)/i.test(url);

/** The first image or video of a post, so a reviewer sees what will actually go out. */
function MediaThumb({ post, className = '' }: { post: Post; className?: string }) {
  const urls: string[] = (post as any).mediaUrls || [];
  const first = urls[0];

  return (
    <div
      className={`relative overflow-hidden rounded-xl bg-surface-sunken ${className}`}
    >
      {first ? (
        isVideoUrl(first) ? (
          <>
            <video
              src={`${first}#t=0.1`}
              muted
              playsInline
              preload="metadata"
              className="size-full object-cover"
            />
            <span className="absolute inset-0 grid place-items-center bg-black/20 text-white">
              <PlayIcon style={{ fontSize: 44 }} />
            </span>
          </>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={first} alt="" className="size-full object-cover" />
        )
      ) : (
        <span className="grid size-full place-items-center text-text-subtle">
          <span className="flex flex-col items-center gap-1 text-xs">
            <TextPostIcon />
            Text post
          </span>
        </span>
      )}
      {urls.length > 1 && (
        <span className="absolute right-2 top-2 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-semibold text-white">
          +{urls.length - 1}
        </span>
      )}
    </div>
  );
}

/** All of a post's media: the first large (a video plays), the rest as small thumbnails. */
function MediaGallery({ post }: { post: Post }) {
  const urls: string[] = (post as any).mediaUrls || [];
  if (urls.length === 0) return <MediaThumb post={post} className="aspect-video w-full" />;

  const [first, ...rest] = urls;
  return (
    <div className="flex flex-col gap-2">
      {isVideoUrl(first) ? (
        <video
          src={`${first}#t=0.1`}
          controls
          preload="metadata"
          className="aspect-video w-full rounded-xl bg-black object-contain"
        />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={first}
          alt=""
          className="aspect-video w-full rounded-xl bg-surface-sunken object-cover"
        />
      )}
      {rest.length > 0 && (
        <div className="grid grid-cols-4 gap-1.5">
          {rest.slice(0, 8).map((url) => (
            <div key={url} className="relative aspect-square overflow-hidden rounded-lg bg-surface-sunken">
              {isVideoUrl(url) ? (
                <>
                  <video src={`${url}#t=0.1`} muted preload="metadata" className="size-full object-cover" />
                  <span className="absolute inset-0 grid place-items-center bg-black/25 text-white">
                    <PlayIcon style={{ fontSize: 20 }} />
                  </span>
                </>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={url} alt="" className="size-full object-cover" />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Where the post will publish, as the platforms' own logos and account names. */
function PlatformChips({ post }: { post: Post }) {
  const platforms = (post.platforms || []) as any[];
  if (platforms.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1.5">
      {platforms.map((entry) => {
        const platform = entry.socialAccount?.platform;
        return (
          <span
            key={entry.id || entry.socialAccountId}
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-xs font-medium text-text"
          >
            {platform && (
              <PlatformIcon
                platform={platform}
                sx={{ fontSize: 14, color: getPlatformColor(platform) }}
              />
            )}
            {entry.socialAccount?.accountName || (platform ? getPlatformName(platform) : 'Account')}
          </span>
        );
      })}
    </div>
  );
}

/**
 * When a post goes out once approved, as the one line a reviewer most needs.
 *
 * Highlighted rather than left as grey text: it decides whether to approve now and what
 * approving does.
 */
function GoesOut({ at, compact = false }: { at: Date | null; compact?: boolean }) {
  const passed = at ? at.getTime() <= Date.now() : false;

  return (
    <div
      className={`flex items-start gap-2.5 rounded-xl border px-3.5 ${compact ? 'py-2' : 'py-2.5'} ${
        at
          ? passed
            ? 'border-warning/40 bg-warning-surface'
            : 'border-brand/30 bg-brand/[0.07]'
          : 'border-success/30 bg-success-surface'
      }`}
    >
      <ClockIcon
        style={{ fontSize: 18 }}
        className={`mt-0.5 shrink-0 ${at ? (passed ? 'text-warning' : 'text-brand') : 'text-success'}`}
      />
      <div className="min-w-0">
        <p className="text-sm font-semibold text-text">
          {at ? format(at, 'EEE d MMM, h:mm a') : 'As soon as you approve it'}
        </p>
        <p className="text-xs text-text-muted">
          {at
            ? passed
              ? 'That time has passed, so it goes out right after approval.'
              : 'The time its author chose. It goes out then.'
            : 'Its author set no time, so approving publishes it straight away.'}
        </p>
      </div>
    </div>
  );
}

export default function ApprovalsPage() {
  const router = useRouter();
  const { hasPermission } = usePermissions();
  const { trackBackgroundPublish } = usePublishNotifications();
  const [posts, setPosts] = useState<Post[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Approval Dialog
  const [approveDialog, setApproveDialog] = useState(false);
  const [selectedPost, setSelectedPost] = useState<Post | null>(null);
  const [approveComments, setApproveComments] = useState('');
  const [approving, setApproving] = useState(false);
  // Someone who can publish may send an approved post out now instead of at its set time.
  const [publishNowInstead, setPublishNowInstead] = useState(false);

  // Rejection Dialog
  const [rejectDialog, setRejectDialog] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectComments, setRejectComments] = useState('');
  const [rejecting, setRejecting] = useState(false);

  useEffect(() => {
    fetchPendingPosts();
  }, []);

  // Someone else approved, rejected or submitted a post: refresh the queue.
  useEffect(() => {
    const onChanged = (event: Event) => {
      if (((event as CustomEvent).detail?.resources ?? []).includes('posts')) fetchPendingPosts(true);
    };
    window.addEventListener(ORG_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(ORG_CHANGED_EVENT, onChanged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** `quiet` refreshes in place, without the loading state, for pushed changes. */
  const fetchPendingPosts = async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const response = await api.getPendingApprovalPosts();
      setPosts(response.data);
    } catch (err: any) {
      console.error('Error fetching pending posts:', err);
      setError(err.response?.data?.message || 'Failed to load pending posts');
    } finally {
      setLoading(false);
    }
  };

  const handleApproveClick = (post: Post) => {
    setSelectedPost(post);
    setPublishNowInstead(false);
    setApproveComments('');
    setApproveDialog(true);
  };

  /** The author's chosen time, if the post carries one. */
  const plannedTime = (post: Post | null): Date | null => {
    const when = (post as any)?.schedules?.[0]?.scheduledFor;
    return when ? new Date(when) : null;
  };

  const handleRejectClick = (post: Post) => {
    setSelectedPost(post);
    setRejectDialog(true);
  };

  const handleApprove = async () => {
    if (!selectedPost) return;

    setApproving(true);
    try {
      await api.approvePost(selectedPost.id, {
        comments: approveComments,
      });
      // A post with no time is published by the approval itself. One with a time waits for
      // it, unless the approver asked for it to go now.
      if (publishNowInstead && plannedTime(selectedPost)) {
        const res = await api.publishPostNow(selectedPost.id, { background: true });
        if (res.data?.queued) {
          trackBackgroundPublish({
            postId: selectedPost.id,
            postTitle: selectedPost.title || selectedPost.content?.slice(0, 60) || 'Post',
            channels: res.data.channels || [],
          });
        }
      }
      setSuccess(
        plannedTime(selectedPost) && !publishNowInstead
          ? 'Approved. It will go out at the time the author chose.'
          : 'Approved. Publishing in the background — each channel will notify you when posted.',
      );
      setApproveDialog(false);
      setApproveComments('');
      fetchPendingPosts();
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to approve post');
    } finally {
      setApproving(false);
    }
  };

  const handleReject = async () => {
    if (!selectedPost || !rejectReason.trim()) {
      setError('Please provide a reason for rejection');
      return;
    }

    setRejecting(true);
    try {
      await api.rejectPost(selectedPost.id, {
        reason: rejectReason,
        comments: rejectComments,
      });
      setSuccess('Post rejected!');
      setRejectDialog(false);
      setRejectReason('');
      setRejectComments('');
      fetchPendingPosts();
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to reject post');
    } finally {
      setRejecting(false);
    }
  };

  const authorName = (post: Post | null) =>
    [post?.createdBy?.firstName, post?.createdBy?.lastName].filter(Boolean).join(' ') ||
    post?.createdBy?.email ||
    'A team member';

  return (
    <div className="w-full">
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <IconButton label="Back to posts" onClick={() => router.push('/posts')}>
              <ArrowBackIcon fontSize="small" />
            </IconButton>
            Approval Queue
            {posts.length > 0 && <Badge tone="warning">{posts.length} waiting</Badge>}
          </span>
        }
        description="Look over each post, then approve or reject it. Approving one with no set time publishes it straight away."
        className="mb-6"
      />

      {success && (
        <Alert tone="success" onClose={() => setSuccess(null)} className="mb-4">
          {success}
        </Alert>
      )}
      {error && (
        <Alert tone="danger" onClose={() => setError(null)} className="mb-4">
          {error}
        </Alert>
      )}

      {loading ? (
        <Loading label="Loading the queue…" />
      ) : posts.length === 0 ? (
        <EmptyState title="No posts pending approval" description="All caught up." />
      ) : (
        <div className="grid auto-rows-fr gap-4 lg:grid-cols-2">
          {posts.map((post) => (
            <Card key={post.id} className="h-full">
              <CardBody className="flex h-full flex-col gap-4">
                <MediaGallery post={post} />

                <div className="flex min-w-0 flex-1 flex-col gap-3">
                  <div className="flex items-center gap-3">
                    <Avatar name={authorName(post)} />
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-text">{authorName(post)}</p>
                      {post.createdBy?.email && (
                        <p className="truncate text-xs text-text-muted">{post.createdBy.email}</p>
                      )}
                      <p className="text-xs text-text-muted">
                        Submitted {format(new Date(post.createdAt), 'MMM d, yyyy · h:mm a')}
                        {post.client ? ` · Client: ${post.client.name}` : ''}
                      </p>
                    </div>
                  </div>

                  <div className="min-w-0">
                    {realTitle(post.title) && (
                      <h2 className="mb-1 text-base font-semibold text-text">
                        {realTitle(post.title)}
                      </h2>
                    )}
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-text">
                      {post.content}
                    </p>
                    {post.hashtags && post.hashtags.length > 0 && (
                      <p className="mt-1.5 break-words text-xs text-brand">
                        {post.hashtags.map((tag) => `#${tag}`).join(' ')}
                      </p>
                    )}
                    {(post as any).mentions?.length > 0 && (
                      <p className="mt-1 break-words text-xs text-text-muted">
                        {((post as any).mentions as string[])
                          .map((m) => `@${m.replace(/^@/, '')}`)
                          .join(' ')}
                      </p>
                    )}
                  </div>

                  {((post as any).linkUrl || (post as any).firstComment) && (
                    <dl className="space-y-1 rounded-xl bg-surface-muted/60 px-3.5 py-2.5 text-[13px]">
                      {(post as any).linkUrl && (
                        <div className="flex gap-2">
                          <dt className="w-24 shrink-0 text-text-muted">Link</dt>
                          <dd className="min-w-0 break-all text-text">{(post as any).linkUrl}</dd>
                        </div>
                      )}
                      {(post as any).firstComment && (
                        <div className="flex gap-2">
                          <dt className="w-24 shrink-0 text-text-muted">First comment</dt>
                          <dd className="min-w-0 whitespace-pre-wrap break-words text-text">
                            {(post as any).firstComment}
                          </dd>
                        </div>
                      )}
                    </dl>
                  )}

                  <div>
                    <p className="mb-1.5 text-xs text-text-muted">Goes to</p>
                    <PlatformChips post={post} />
                  </div>

                  <GoesOut at={plannedTime(post)} compact />

                  <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                    <Button variant="primary" onClick={() => handleApproveClick(post)}>
                      <ApproveIcon fontSize="small" />
                      Approve
                    </Button>
                    <Button variant="danger" onClick={() => handleRejectClick(post)}>
                      <RejectIcon fontSize="small" />
                      Reject
                    </Button>
                  </div>
                </div>
              </CardBody>
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={approveDialog}
        onClose={() => !approving && setApproveDialog(false)}
        title="Approve this post"
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setApproveDialog(false)} disabled={approving}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleApprove} disabled={approving}>
              {approving ? (
                <Spinner className="size-4" />
              ) : plannedTime(selectedPost) && !publishNowInstead ? (
                'Approve'
              ) : (
                'Approve and publish'
              )}
            </Button>
          </>
        }
      >
        {selectedPost && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-[140px_minmax(0,1fr)]">
              <MediaThumb post={selectedPost} className="aspect-square w-full" />
              <div className="min-w-0 space-y-2">
                <div>
                  <p className="text-sm font-semibold text-text">{authorName(selectedPost)}</p>
                  {selectedPost.createdBy?.email && (
                    <p className="text-xs text-text-muted">{selectedPost.createdBy.email}</p>
                  )}
                </div>
                <p className="line-clamp-4 whitespace-pre-wrap break-words text-sm text-text">
                  {selectedPost.content}
                </p>
                <PlatformChips post={selectedPost} />
              </div>
            </div>

            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-text-subtle">
                What approving does
              </p>
              <GoesOut
                at={publishNowInstead ? null : plannedTime(selectedPost)}
              />
            </div>

            {plannedTime(selectedPost) && hasPermission('posts', 'publish') && (
              <Checkbox
                checked={publishNowInstead}
                onChange={setPublishNowInstead}
                label="Publish it now instead of waiting for that time"
              />
            )}

            <Textarea
              label="Comment (optional)"
              rows={2}
              value={approveComments}
              onChange={(e) => setApproveComments(e.target.value)}
            />
          </div>
        )}
      </Modal>

      <Modal
        open={rejectDialog}
        onClose={() => setRejectDialog(false)}
        title="Reject this post"
        description="The author sees the reason, so say what needs changing."
        footer={
          <>
            <Button variant="secondary" onClick={() => setRejectDialog(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleReject}
              disabled={rejecting || !rejectReason.trim()}
            >
              {rejecting ? <Spinner className="size-4" /> : 'Reject'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {selectedPost && (
            <div className="flex gap-3 rounded-xl bg-surface-muted/60 p-3">
              <MediaThumb post={selectedPost} className="size-16 shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-text">{authorName(selectedPost)}</p>
                {selectedPost.createdBy?.email && (
                  <p className="text-xs text-text-muted">{selectedPost.createdBy.email}</p>
                )}
                <p className="mt-1 line-clamp-2 break-words text-sm text-text">
                  {selectedPost.content}
                </p>
              </div>
            </div>
          )}
          <Input
            label="Reason for rejection"
            required
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="e.g. content needs revision, incorrect branding…"
          />
          <Textarea
            label="Additional comments (optional)"
            rows={3}
            value={rejectComments}
            onChange={(e) => setRejectComments(e.target.value)}
            placeholder="Provide detailed feedback…"
          />
        </div>
      </Modal>
    </div>
  );
}

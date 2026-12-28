'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useTourAction } from '@/hooks/useTourAction';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  Dropdown,
  IconButton,
  MenuItem,
  Modal,
  Tabs,
  Textarea,
  Tooltip,
  SegmentedControl,
} from '@/components/ui';
import {
  Add as AddIcon,
  MoreVert as MoreVertIcon,
  Schedule as ScheduleIcon,
  OpenInNew as OpenInNewIcon,
  CheckCircle as ApprovedIcon,
  Cancel as RejectedIcon,
  HourglassEmpty as PendingIcon,
  Edit as EditIcon,
  Delete as DeleteIcon,
  Visibility as VisibilityIcon,
  Send as SendIcon,
  FavoriteBorder as LikeIcon,
  ChatBubbleOutline as CommentIcon,
  ShareOutlined as ShareIcon,
  VisibilityOutlined as ImpressionsIcon,
  Public as PublishedIcon,
  ErrorOutline as FailedIcon,
  Archive as ArchivedIcon,
  Refresh as RetryIcon,
  Repeat as RepeatIcon,
} from '@/components/icons';
import { useRouter, useSearchParams } from 'next/navigation';
import { usePosts, useDeleteScheduledPost, useSubmitForApproval } from '@/hooks/useQueries';
import { Post, PostStatus } from '@/types/post';
import { format } from 'date-fns';
import api from '@/services/api';
import toast from '@/utils/toast';
import { HelpButton } from '@/components/help/HelpProvider';
import { useConfirm } from '@/hooks/useConfirm';
import { usePermissions } from '@/hooks/usePermissions';
import { usePublishNotifications } from '@/contexts/PublishNotificationsContext';
import { useUser } from '@/hooks/useUser';
import { usePlanLimits } from '@/hooks/usePlanLimits';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import PostMedia from '@/components/posts/PostMedia';
import { RepostModal } from '@/components/posts/RepostModal';
import { EditPublishedModal } from '@/components/posts/EditPublishedModal';
import { SkeletonPost } from '@/components/skeletons/SkeletonCard';
import { FadeIn } from '@/components/animations/FadeIn';
import { capitalize } from '@/config/marketplaceStatus';

// Published first: it is what the page opens on, then what is coming up, then work in progress.
const TABS = [
  { label: 'Published', status: PostStatus.PUBLISHED },
  { label: 'Scheduled', status: PostStatus.SCHEDULED },
  { label: 'Drafts', status: PostStatus.DRAFT },
  { label: 'Pending approval', status: PostStatus.PENDING_APPROVAL },
  { label: 'Approved', status: PostStatus.APPROVED },
  { label: 'Rejected', status: PostStatus.REJECTED },
  { label: 'Archived', status: PostStatus.ARCHIVED },
];


/**
 * Engagement summed across the platforms a post went to.
 *
 * Summed rather than shown per platform because the card has room for one number each,
 * and "how did this post do" is the question being asked. Returns null when nothing has
 * reported yet, so a card with no data shows nothing instead of a row of zeros.
 */
function totalEngagement(post: any) {
  const platforms = post?.platforms || [];
  const totals = { likes: 0, comments: 0, shares: 0, impressions: 0, engagement: 0 };
  let reported = false;

  for (const platform of platforms) {
    const analytics = platform?.analytics;
    if (!analytics) continue;

    reported = true;
    totals.likes += Number(analytics.likes || 0);
    totals.comments += Number(analytics.comments || 0);
    totals.shares += Number(analytics.shares || 0);
    totals.impressions += Number(analytics.impressions || 0);
    totals.engagement += Number(analytics.engagement || 0);
  }

  return reported ? totals : null;
}

type SortOrder = 'release' | 'recent';

/**
 * When a post goes (or went) out: the first platform it published to, else its
 * schedule. Null for drafts and anything else with no date yet.
 */
function releaseTime(post: any): number | null {
  const published = (post.platforms || [])
    .map((p: any) => p.publishedAt)
    .filter(Boolean)
    .map((value: string) => new Date(value).getTime())
    .sort((a: number, b: number) => a - b)[0];
  if (published) return published;
  const scheduled = post.schedules?.[0]?.scheduledFor;
  return scheduled ? new Date(scheduled).getTime() : null;
}

/**
 * "Nearest release date" is distance from now, in either direction: on the
 * Scheduled tab that is the next one to go out, on Published the one that went
 * out last. Undated posts follow, newest first. "Recently added" is creation
 * time, newest first.
 */
function sortPosts(posts: any[], order: SortOrder): any[] {
  const created = (post: any) => new Date(post.createdAt).getTime() || 0;
  const now = Date.now();
  return [...posts].sort((a, b) => {
    if (order === 'recent') return created(b) - created(a);
    const left = releaseTime(a);
    const right = releaseTime(b);
    if (left === null && right === null) return created(b) - created(a);
    if (left === null) return 1;
    if (right === null) return -1;
    return Math.abs(left - now) - Math.abs(right - now);
  });
}

export default function PostsPage() {
  const confirm = useConfirm();
  const router = useRouter();
  const { trackBackgroundPublish } = usePublishNotifications();
  // What this role may do: shown once permissions are known. A Viewer only reads.
  const { can: may } = usePermissions();
  const { user: me } = useUser();
  const { limits: planLimits, isActual: planKnown } = usePlanLimits();
  // A Content Creator edits anyone's posts but deletes only their own.
  const isContentCreator = me?.role === 'content_creator';
  const mayDelete = (post: any) =>
    may('posts', 'delete') && (!isContentCreator || post.createdById === me?.id);
  // Publish now: anyone who can publish, or anyone who writes posts while approvals
  // do not apply, or once the post is approved. Mirrors the server's rule.
  const approvalsApply =
    isContentCreator ||
    (!!(me?.organization as any)?.settings?.approval?.requireApproval &&
      (!planKnown || planLimits.hasApprovalWorkflows !== false));
  const mayPublishNow = (post: any) =>
    may('posts', 'publish') ||
    (may('posts', 'write') &&
      (!approvalsApply ||
        post.status === PostStatus.APPROVED ||
        post.status === PostStatus.PARTIALLY_PUBLISHED ||
        post.status === PostStatus.PUBLISHED));

  // The tour's "open the composer" step. The composer is its own page, so the
  // action is the navigation rather than a dialog.
  useTourAction('new-post', () => router.push('/posts/create'));
  const searchParams = useSearchParams();
  const [selectedPost, setSelectedPost] = useState<Post | null>(null);
  const [repostingPost, setRepostingPost] = useState<any | null>(null);
  // A live post being edited on its platforms.
  const [editingLiveId, setEditingLiveId] = useState<string | null>(null);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  // null until known, so the empty state does not flash the wrong button.
  const [hasChannels, setHasChannels] = useState<boolean | null>(null);
  useEffect(() => {
    api
      .getSocialAccounts()
      .then((res) => setHasChannels((res.data || []).some((account: any) => account.isActive !== false)))
      .catch(() => setHasChannels(true));
  }, []);

  const tabs = TABS;

  // The tab and platform filter live in the URL so a refresh, a bookmark or a
  // shared link all land back on the same view.
  const statusParam = searchParams.get('status');
  const tabFromUrl = tabs.findIndex((tab) => tab.status === statusParam);
  const currentTab = tabFromUrl === -1 ? 0 : tabFromUrl;
  const platformFilter = searchParams.get('platform') || 'all';
  // Nearest release date first by default: what is about to go out (or just went
  // out) is what people open this page to check.
  const sortOrder: SortOrder = searchParams.get('sort') === 'recent' ? 'recent' : 'release';

  const setQuery = (updates: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    Object.entries(updates).forEach(([key, value]) => {
      if (value === null) {
        params.delete(key);
      } else {
        params.set(key, value);
      }
    });
    // replace, not push: flipping tabs should not pile up history entries.
    router.replace(`/posts?${params.toString()}`, { scroll: false });
  };

  // React Query hooks
  const currentStatus = tabs[currentTab].status;
  const { data: allPosts = [], isLoading: loading, error: queryError, refetch } = usePosts({ status: currentStatus });

  // Which platforms actually appear in this tab, so the filter never offers an
  // option that would empty the list.
  const availablePlatforms: string[] = Array.from(
    new Set(
      (allPosts as any[]).flatMap((post: any) =>
        (post.platforms || [])
          .map((postPlatform: any) => postPlatform.socialAccount?.platform)
          .filter(Boolean),
      ),
    ),
  ).sort() as string[];

  const filteredPosts: any[] =
    platformFilter === 'all'
      ? allPosts
      : // Scope each card to the chosen platform too, so its account, failures,
        // engagement and live links are that platform's alone.
        (allPosts as any[])
          .map((post: any) => ({
            ...post,
            platforms: (post.platforms || []).filter(
              (postPlatform: any) => postPlatform.socialAccount?.platform === platformFilter,
            ),
          }))
          .filter((post: any) => post.platforms.length > 0);

  const posts: any[] = sortPosts(filteredPosts, sortOrder);
  const deletePostMutation = useDeleteScheduledPost();
  const submitForApprovalMutation = useSubmitForApproval();

  const error = queryError ? (queryError as any).response?.data?.message || 'Failed to load posts' : null;

  const handleMenuClose = () => setSelectedPost(null);

  const handleViewDetails = () => {
    if (selectedPost) {
      router.push(`/posts/${selectedPost.id}`);
    }
    handleMenuClose();
  };

  const handleEdit = () => {
    if (selectedPost) {
      router.push(`/posts/${selectedPost.id}/edit`);
    }
    handleMenuClose();
  };

  const handleDelete = async () => {
    if (!selectedPost) return;

    if (await confirm({
      title: 'Delete this post?',
      message: 'This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    })) {
      try {
        await deletePostMutation.mutateAsync(selectedPost.id);
        // Cache is automatically updated by React Query
      } catch (err: any) {
        toast.error(err.response?.data?.message || 'Failed to delete post');
      }
    }
    handleMenuClose();
  };

  /**
   * Publish a saved post to its platforms straight away.
   *
   * Available on anything not already fully published, which is what makes a failed or
   * partly-failed publish recoverable without recreating the post.
   */
  const handlePublishNow = async () => {
    if (!selectedPost) return;
    const post = selectedPost;
    handleMenuClose();

    if (!(await confirm({
      title: `Publish "${post.title || 'this post'}" now?`,
      message: 'It goes out to every connected platform immediately. This cannot be undone from here.',
      confirmLabel: 'Publish now',
    }))) {
      return;
    }

    await publishPost(post.id);
    await refetch();
  };

  /** Retry only failed platform(s) on a post without reposting live channels. */
  const handleRetryFailed = async (post: any, postPlatformId?: string) => {
    handleMenuClose();

    const failedTargets = (post.platforms || []).filter(
      (pp: any) =>
        pp.publishStatus === 'failed' &&
        pp.socialAccount &&
        (!postPlatformId || pp.id === postPlatformId),
    );
    if (failedTargets.length === 0) return;

    const platformNames = failedTargets
      .map((pp: any) => getPlatformName(pp.socialAccount?.platform))
      .join(', ');

    if (!(await confirm({
      title: `Retry publishing on ${platformNames}?`,
      message: 'Only failed platform(s) will be retried. Channels where this post is already published will not be reposted.',
      confirmLabel: 'Retry now',
    }))) {
      return;
    }

    try {
      setPublishingId(post.id);
      const response = postPlatformId
        ? await api.retryFailedPlatform(post.id, postPlatformId, { background: true })
        : await api.retryFailedPlatforms(post.id, { background: true });
      const data = response.data;

      if (data?.queued) {
        trackBackgroundPublish({
          postId: post.id,
          postTitle: post.title || post.content?.slice(0, 60) || 'Post',
          channels: data.channels || [],
        });
        await refetch();
        return;
      }

      const failed = data?.failed ?? 0;
      const succeeded = data?.success ?? 0;

      if (failed > 0) {
        const reasons = (data?.results || [])
          .filter((r: any) => !r.success)
          .map((r: any) => `${getPlatformName(r.platform)}: ${r.error}`)
          .join(' · ');
        toast.error(
          succeeded > 0
            ? `Published to ${succeeded} of ${succeeded + failed} retried accounts. ${reasons}`
            : `Retry failed: ${reasons}`,
        );
      }
      await refetch();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to retry publishing');
    } finally {
      setPublishingId(null);
    }
  };

  /** Publish one post in the background; per-channel alerts arrive as each finishes. */
  const publishPost = async (postId: string): Promise<boolean> => {
    try {
      setPublishingId(postId);
      const response = await api.publishPostNow(postId, { background: true });
      const data = response.data;

      if (data?.queued) {
        const post = data.post;
        trackBackgroundPublish({
          postId,
          postTitle: post?.title || post?.content?.slice(0, 60) || 'Post',
          channels: data.channels || [],
        });
        return true;
      }

      const failed = data?.failed ?? 0;
      const succeeded = data?.success ?? 0;

      if (failed > 0) {
        const reasons = (data?.results || [])
          .filter((r: any) => !r.success)
          .map((r: any) => `${r.platform}: ${r.error}`)
          .join(' · ');
        toast.error(`Published to ${succeeded} of ${succeeded + failed} accounts. ${reasons}`);
      }
      return true;
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to publish post');
      return false;
    } finally {
      setPublishingId(null);
    }
  };

  // Arriving from the "your post missed its slot" email, whose button links to
  // /posts?publish=<id>: confirm, publish it and land on the Published tab. The ref
  // keeps React's dev double-effect from asking twice; the server refuses an
  // already-published post regardless.
  const publishParam = searchParams.get('publish');
  const handledPublishParam = useRef<string | null>(null);
  useEffect(() => {
    if (!publishParam || handledPublishParam.current === publishParam) return;
    handledPublishParam.current = publishParam;
    (async () => {
      // Name the post the way the email did. If it can't be loaded, still ask;
      // the publish itself reports a missing post.
      const post = await api.getPost(publishParam).then((res) => res.data).catch(() => null);
      const label = post?.title || post?.content?.slice(0, 60);
      const confirmed = await confirm({
        title: label ? `Publish "${label}" now?` : 'Publish this post now?',
        message: 'It missed its scheduled time. It goes out to every connected platform immediately. This cannot be undone from here.',
        confirmLabel: 'Publish now',
      });
      const ok = confirmed && (await publishPost(publishParam));
      setQuery(ok ? { publish: null, status: PostStatus.PUBLISHED } : { publish: null });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publishParam]);

  const handleSubmitForApprovalClick = async (postId: string) => {
    try {
      await submitForApprovalMutation.mutateAsync({ postId });
      // Cache is automatically updated by React Query
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to submit for approval');
    }
  };

  // Reviewing a pending post, right on its card: nothing separate to open.
  const [rejectingPost, setRejectingPost] = useState<any | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  /** The time the author chose, if the post carries one. */
  const plannedTimeOf = (post: any): Date | null => {
    const at = post.schedules?.[0]?.scheduledFor;
    return at ? new Date(at) : null;
  };

  const handleApprovePending = async (post: any) => {
    const at = plannedTimeOf(post);
    const ok = await confirm({
      title: 'Approve this post?',
      message: at
        ? `It will go out at ${at.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}, the time its author chose.`
        : 'The author set no time, so it is published as soon as you approve it.',
      confirmLabel: at ? 'Approve' : 'Approve and publish',
    });
    if (!ok) return;

    setReviewingId(post.id);
    try {
      await api.approvePost(post.id, {});
      await refetch();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to approve the post');
    } finally {
      setReviewingId(null);
    }
  };

  const handleRejectPending = async () => {
    if (!rejectingPost || !rejectReason.trim()) return;
    setReviewingId(rejectingPost.id);
    try {
      await api.rejectPost(rejectingPost.id, { reason: rejectReason.trim() });
      setRejectingPost(null);
      setRejectReason('');
      await refetch();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Failed to reject the post');
    } finally {
      setReviewingId(null);
    }
  };

  /** When the first platform actually went live, or null while nothing has published. */
  const publishedAt = (post: any): string | null =>
    (post.platforms || [])
      .map((p: any) => p.publishedAt)
      .filter(Boolean)
      .sort()[0] || null;

  /** Live URLs the platforms handed back at publish time. */
  const livePostLinks = (post: any): Array<{ platform: string; url: string }> =>
    (post.platforms || [])
      .filter((p: any) => p.publishedUrl)
      .map((p: any) => ({ platform: p.socialAccount?.platform, url: p.publishedUrl }));

  const getStatusIcon = (status: PostStatus) => {
    switch (status) {
      case PostStatus.DRAFT:
        return <EditIcon fontSize="small" />;
      case PostStatus.PENDING_APPROVAL:
        return <PendingIcon fontSize="small" />;
      case PostStatus.APPROVED:
        return <ApprovedIcon fontSize="small" />;
      case PostStatus.SCHEDULED:
        return <ScheduleIcon fontSize="small" />;
      case PostStatus.REJECTED:
        return <RejectedIcon fontSize="small" />;
      case PostStatus.PUBLISHED:
        return <PublishedIcon fontSize="small" />;
      case PostStatus.PARTIALLY_PUBLISHED:
        return <FailedIcon fontSize="small" />;
      case PostStatus.FAILED:
        return <FailedIcon fontSize="small" />;
      case PostStatus.ARCHIVED:
        return <ArchivedIcon fontSize="small" />;
      default:
        return null;
    }
  };

  const getStatusTone = (
    status: PostStatus,
  ): 'success' | 'danger' | 'warning' | 'info' | 'neutral' => {
    switch (status) {
      case PostStatus.APPROVED:
      case PostStatus.PUBLISHED:
        return 'success';
      // Partially published: went live on some platforms but failed on at least one.
      // Warning rather than danger so it's clearly different from a total failure.
      case PostStatus.PARTIALLY_PUBLISHED:
        return 'warning';
      case PostStatus.REJECTED:
      case PostStatus.FAILED:
        return 'danger';
      case PostStatus.PENDING_APPROVAL:
        return 'warning';
      case PostStatus.SCHEDULED:
        return 'info';
      default:
        return 'neutral';
    }
  };

  /* minmax(0, 1fr) rather than 1fr: a bare 1fr is minmax(auto, 1fr), and `auto`
     refuses to shrink below the content's intrinsic width. One long caption or
     run of hashtags then widens its column and pushes the whole grid past the
     viewport, which is why cards were clipped at both edges. */
  const GRID =
    'grid gap-6 [grid-template-columns:minmax(0,1fr)] md:[grid-template-columns:repeat(2,minmax(0,1fr))] lg:[grid-template-columns:repeat(3,minmax(0,1fr))]';

  return (
    <>
      <div className="w-full">
        {/* Pinned under the app bar, as on Create Post, so the button stays in reach. The
            negative margins stretch its background over the layout's own padding. */}
        <div className="sticky top-16 z-20 -mx-4 mb-1 flex items-center justify-between gap-4 bg-canvas px-4 pb-2 pt-1 sm:-mx-6 sm:px-6">
          <div className="flex items-center gap-2">
            <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Posts</h1>
            <HelpButton topic="creating-posts" />
          </div>
          {may('posts', 'write') && (
            <Button
              variant="primary"
              icon={<AddIcon fontSize="small" />}
              onClick={() => router.push('/posts/create')}
            >
              Create post
            </Button>
          )}
        </div>

        <Tabs
          className="mb-3 overflow-x-auto"
          value={tabs[currentTab].status}
          onChange={(id) => setQuery({ status: id, platform: null })}
          items={tabs.map((tab) => ({ id: tab.status, label: tab.label }))}
          tone="brand"
        />

        {(availablePlatforms.length > 1 || (allPosts as any[]).length > 1) && (
          // Every platform visible at once rather than hidden behind a dropdown: the
          // whole question here is "which channels do I have posts on", and a closed
          // select answers it only after a click.
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {availablePlatforms.length > 1 && (
            <>
            <button
              type="button"
              onClick={() => setQuery({ platform: null })}
              className={
                platformFilter === 'all'
                  ? 'rounded-full border border-brand bg-brand px-3 py-1 text-[13px] font-medium text-white'
                  : 'rounded-full border border-border px-3 py-1 text-[13px] font-medium text-text transition-colors hover:bg-surface-muted'
              }
            >
              All platforms
            </button>

            {availablePlatforms.map((platform) => {
              const selected = platformFilter === platform;

              return (
                <button
                  key={platform}
                  type="button"
                  // Clicking the active one clears it, so the filter can be undone
                  // without hunting for the "All" chip.
                  onClick={() => setQuery({ platform: selected ? null : platform })}
                  className={
                    selected
                      ? 'inline-flex items-center gap-1 rounded-full border border-brand bg-brand px-3 py-1 text-[13px] font-medium text-white'
                      : 'inline-flex items-center gap-1 rounded-full border border-border px-3 py-1 text-[13px] font-medium text-text transition-colors hover:bg-surface-muted'
                  }
                >
                  <PlatformIcon
                    platform={platform}
                    sx={{ fontSize: 14, color: selected ? 'inherit' : getPlatformColor(platform) }}
                  />
                  {getPlatformName(platform)}
                </button>
              );
            })}
            </>
            )}

            <span className="ml-2 text-sm text-text-muted">
              {posts.length} {posts.length === 1 ? 'post' : 'posts'}
            </span>

            <SegmentedControl<SortOrder>
              className="ml-auto"
              size="sm"
              value={sortOrder}
              onChange={(value) => setQuery({ sort: value === 'release' ? null : value })}
              options={[
                { value: 'release', label: 'Nearest release date' },
                { value: 'recent', label: 'Recently added' },
              ]}
            />
          </div>
        )}

        {loading ? (
          <div className={GRID}>
            {Array.from({ length: 6 }).map((_, index) => (
              <SkeletonPost key={index} />
            ))}
          </div>
        ) : error ? (
          <Alert tone="danger" className="mb-6">
            {error}
          </Alert>
        ) : posts.length === 0 ? (
          <div className="py-16 text-center">
            {hasChannels === false ? (
              <>
                <p className="mb-1 text-base font-semibold text-text">No channels connected yet</p>
                <p className="mb-6 text-sm text-text-muted">Connect a social channel to start posting.</p>
                <Button variant="primary" onClick={() => router.push('/social-accounts')}>
                  Connect social channel
                </Button>
              </>
            ) : (
              <>
                <p className="mb-1 text-base font-semibold text-text">No posts here yet</p>
                <p className="mb-6 text-sm text-text-muted">Posts in this stage will show up here.</p>
                {may('posts', 'write') && (
                  <Button
                    variant="primary"
                    icon={<AddIcon fontSize="small" />}
                    onClick={() => router.push('/posts/create')}
                  >
                    {hasChannels ? 'Create your first post' : 'Create post'}
                  </Button>
                )}
              </>
            )}
          </div>
        ) : (
          <div className={GRID}>
            {posts.map((post, index) => (
              <FadeIn key={post.id} delay={index * 0.05} direction="up">
                <Card className="flex h-full flex-col overflow-hidden transition-colors hover:border-border-strong">
                  <CardBody
                    className="flex flex-1 flex-col cursor-pointer"
                    onClick={() => router.push(`/posts/${post.id}`)}
                  >
                    {(() => {
                      const accounts = (post.platforms || []).map((pp: any) => pp.socialAccount).filter(Boolean);
                      const lead = accounts[0];
                      const targetPlatforms: string[] = Array.from(
                        new Set(accounts.map((account: any) => account.platform).filter(Boolean)),
                      );
                      const livePlatforms: string[] = Array.from(
                        new Set(
                          (post.platforms || [])
                            .filter((pp: any) => pp.publishStatus === 'published')
                            .map((pp: any) => pp.socialAccount?.platform)
                            .filter(Boolean),
                        ),
                      );
                      const scheduledFor = post.schedules?.[0]?.scheduledFor;
                      // One date, the one that matters for where the post is now.
                      const when = publishedAt(post)
                        ? format(new Date(publishedAt(post)!), 'MMM d, yyyy · h:mm a')
                        : scheduledFor
                          ? `Scheduled for ${new Date(scheduledFor).toLocaleString(undefined, {
                              timeZone: post.schedules[0].timezone || undefined,
                              month: 'short',
                              day: 'numeric',
                              hour: 'numeric',
                              minute: '2-digit',
                            })}`
                          : `Created ${format(new Date(post.createdAt), 'MMM d, yyyy')}`;
                      return (
                        <div className="mb-3 flex items-center gap-3">
                          <span className="relative shrink-0">
                            <Avatar src={lead?.profileImageUrl} name={lead?.accountName || 'Post'} size={36} />
                            {lead?.platform && (
                              <span className="absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full border-2 border-surface bg-surface">
                                <PlatformIcon platform={lead.platform} sx={{ fontSize: 10, color: getPlatformColor(lead.platform) }} />
                              </span>
                            )}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="flex items-center gap-1.5 text-sm font-semibold text-text">
                              <span className="truncate">{lead?.accountName || 'No channel selected'}</span>
                              {/* Logos instead of "+2 more": where it went live once it
                                  has, otherwise where it is going. */}
                              {(livePlatforms.length > 0 ? livePlatforms : targetPlatforms).map((platform) => (
                                <Tooltip
                                  key={platform}
                                  title={`${livePlatforms.length > 0 ? 'Posted on' : 'Goes to'} ${getPlatformName(platform)}`}
                                >
                                  <span className="flex shrink-0">
                                    <PlatformIcon platform={platform} sx={{ fontSize: 14, color: getPlatformColor(platform) }} />
                                  </span>
                                </Tooltip>
                              ))}
                            </p>
                            <p className="truncate text-xs text-text-subtle">
                              {when}
                              {post.client && ` · ${post.client.name}`}
                            </p>
                          </div>
                          <Dropdown
                            trigger={({ toggle }) => (
                              <IconButton
                                label="Post actions"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedPost(post);
                                  toggle();
                                }}
                              >
                                <MoreVertIcon fontSize="small" />
                              </IconButton>
                            )}
                          >
                            {(close) => (
                              <div onClick={(e) => e.stopPropagation()}>
                                <MenuItem
                                  icon={<VisibilityIcon fontSize="small" />}
                                  onClick={() => {
                                    close();
                                    handleViewDetails();
                                  }}
                                >
                                  View details
                                </MenuItem>
                                {/* The server refuses edits once a post has gone out. */}
                                {may('posts', 'update') &&
                                  post.status !== PostStatus.PUBLISHED &&
                                  post.status !== PostStatus.PARTIALLY_PUBLISHED && (
                                    <MenuItem
                                      icon={<EditIcon fontSize="small" />}
                                      onClick={() => {
                                        close();
                                        handleEdit();
                                      }}
                                    >
                                      Edit
                                    </MenuItem>
                                  )}
                                {may('posts', 'update') &&
                                  (post.status === PostStatus.PUBLISHED ||
                                    post.status === PostStatus.PARTIALLY_PUBLISHED) && (
                                    <MenuItem
                                      icon={<EditIcon fontSize="small" />}
                                      onClick={() => {
                                        close();
                                        setEditingLiveId(post.id);
                                      }}
                                    >
                                      Edit live post
                                    </MenuItem>
                                  )}
                                {(() => {
                                  const retryableFailed = (post.platforms || []).filter(
                                    (pp: any) => pp.publishStatus === 'failed' && pp.socialAccount,
                                  );
                                  const isAlreadyPartiallyOrFullyLive =
                                    post.status === PostStatus.PARTIALLY_PUBLISHED ||
                                    post.status === PostStatus.PUBLISHED;

                                  if (isAlreadyPartiallyOrFullyLive && retryableFailed.length > 0 && mayPublishNow(post)) {
                                    return (
                                      <MenuItem
                                        icon={<RetryIcon fontSize="small" />}
                                        disabled={!!publishingId}
                                        onClick={() => {
                                          close();
                                          handleRetryFailed(
                                            post,
                                            retryableFailed.length === 1 ? retryableFailed[0].id : undefined,
                                          );
                                        }}
                                      >
                                        {publishingId === post.id
                                          ? 'Retrying…'
                                          : retryableFailed.length === 1
                                            ? `Retry ${getPlatformName(retryableFailed[0].socialAccount?.platform)}`
                                            : `Retry failed (${retryableFailed.length})`}
                                      </MenuItem>
                                    );
                                  }

                                  if (mayPublishNow(post) && !isAlreadyPartiallyOrFullyLive) {
                                    return (
                                      <MenuItem
                                        icon={<SendIcon fontSize="small" />}
                                        disabled={!!publishingId}
                                        onClick={() => {
                                          close();
                                          handlePublishNow();
                                        }}
                                      >
                                        {publishingId === post.id ? 'Publishing…' : 'Publish now'}
                                      </MenuItem>
                                    );
                                  }

                                  return null;
                                })()}
                                {may('posts', 'write') && (
                                  <MenuItem
                                    icon={<RepeatIcon fontSize="small" />}
                                    onClick={() => {
                                      close();
                                      const fullPost =
                                        (allPosts as any[]).find((p: any) => p.id === post.id) || post;
                                      setRepostingPost(fullPost);
                                    }}
                                  >
                                    Repost
                                  </MenuItem>
                                )}
                                {mayDelete(post) && (
                                  <MenuItem
                                    icon={<DeleteIcon fontSize="small" />}
                                    onClick={() => {
                                      close();
                                      handleDelete();
                                    }}
                                  >
                                    Delete
                                  </MenuItem>
                                )}
                              </div>
                            )}
                          </Dropdown>
                        </div>
                      );
                    })()}

                    {/* Only what the tab does not already say: a status that differs
                        from the tab's (a partial publish), a failed channel, a queue. */}
                    {(() => {
                      const failedOn = (post.platforms || []).filter(
                        (pp: any) => pp.publishStatus === 'failed' && pp.socialAccount,
                      );
                      const publishingOn = (post.platforms || []).filter(
                        (pp: any) => pp.publishStatus === 'publishing',
                      );
                      // "Partially published" is about the other platforms, which a
                      // platform filter hides; a failure here still shows as its own badge.
                      const showStatus =
                        post.status !== currentStatus &&
                        !(platformFilter !== 'all' && post.status === PostStatus.PARTIALLY_PUBLISHED);
                      const inQueue = post.category && !publishedAt(post);
                      if (!showStatus && failedOn.length === 0 && publishingOn.length === 0 && !inQueue) {
                        return null;
                      }
                      return (
                        <div className="mb-3 flex flex-wrap gap-1.5">
                          {showStatus && (
                            <Badge tone={getStatusTone(post.status)}>
                              {getStatusIcon(post.status)}
                              {capitalize(post.status.replaceAll('_', ' '))}
                            </Badge>
                          )}
                          {publishingOn.length > 0 && (
                            <Badge tone="info">
                              Publishing to {publishingOn.length}{' '}
                              {publishingOn.length === 1 ? 'channel' : 'channels'}…
                            </Badge>
                          )}
                          {failedOn.map((pp: any) => (
                            <span key={pp.id} className="inline-flex items-center gap-1" title={pp.errorMessage || 'Publishing failed'}>
                              <Badge tone="danger">
                                Failed on {getPlatformName(pp.socialAccount?.platform)}
                              </Badge>
                              {mayPublishNow(post) && pp.socialAccount && (
                                <button
                                  type="button"
                                  disabled={!!publishingId}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRetryFailed(post, pp.id);
                                  }}
                                  className="inline-flex items-center gap-0.5 rounded-full border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-text transition-colors hover:bg-surface-muted disabled:opacity-50"
                                >
                                  <RetryIcon sx={{ fontSize: 12 }} />
                                  {publishingId === post.id ? 'Retrying…' : 'Retry'}
                                </button>
                              )}
                            </span>
                          ))}
                          {/* A queued post keeps its category after it goes out; once live,
                              the queue no longer matters on the card. */}
                          {inQueue && <Badge>In queue · {post.category.name}</Badge>}
                        </div>
                      );
                    })()}

                    {/* What the post actually is. A wall of captions all looks the same;
                        the media is what makes a card findable at a glance — and it plays
                        and pages here rather than sending anyone to a detail page. */}
                    {post.mediaUrls && post.mediaUrls.length > 0 && (
                      <PostMedia mediaUrls={post.mediaUrls} contentType={post.contentType} />
                    )}

                    {/* Untitled posts get a title derived from their own content, so
                        showing both would just repeat the same sentence. */}
                    {post.title &&
                      post.title !== 'Untitled Post' &&
                      !post.content.startsWith(post.title.replace(/\.\.\.$/, '')) && (
                        <p className="mb-1 truncate text-[15px] font-semibold text-text">
                          {post.title}
                        </p>
                      )}

                    {/* A caption can be one unbroken token — a long hashtag or a URL —
                        which the line clamp does not help with, since clamping limits
                        height and this overflows on width. */}
                    <p className="mb-4 line-clamp-3 min-h-[4.5rem] break-words text-sm leading-relaxed text-text [overflow-wrap:anywhere]">
                      {post.content}
                    </p>

                    {/* Footer: how it did, and the way to the live post. Impressions
                        are owner-only data, which is why they can be shown here and
                        never for a competitor. */}
                    {(() => {
                      // A post still waiting for approval has not been seen by anyone: a row of
                      // zero likes and comments says nothing and only crowds the review panel.
                      if (post.status === PostStatus.PENDING_APPROVAL) return null;
                      // Numbers only exist once a post has gone out. A draft, scheduled or
                      // rejected card showed a row of zeros, which is noise rather than data.
                      const wentOut =
                        post.status === PostStatus.PUBLISHED ||
                        post.status === PostStatus.PARTIALLY_PUBLISHED ||
                        post.status === PostStatus.ARCHIVED;
                      const totals = wentOut ? totalEngagement(post) : null;
                      const links = livePostLinks(post);
                      if (!totals && links.length === 0) return null;

                      const stat = (Icon: any, value: number, label: string) => (
                        <Tooltip title={label}>
                          <span className="flex shrink-0 items-center gap-1 text-xs text-text-muted tabular-nums">
                            <Icon style={{ fontSize: 15 }} />
                            {value.toLocaleString()}
                          </span>
                        </Tooltip>
                      );

                      return (
                        <div className="mt-auto flex items-center gap-4 border-t border-border pt-3">
                          {/* The numbers sit together, left, as one group... */}
                          {totals && (
                            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                              {stat(LikeIcon, totals.likes, 'Likes')}
                              {stat(CommentIcon, totals.comments, 'Comments')}
                              {stat(ShareIcon, totals.shares, 'Shares')}
                              {stat(ImpressionsIcon, totals.impressions, 'Impressions')}
                            </div>
                          )}

                          {/* ...and the live links are just the platform's logo, at the right,
                              with the name in the tooltip: no wording to crowd the numbers. */}
                          {links.length > 0 && (
                            <div className="ml-auto flex shrink-0 items-center gap-1.5">
                              {links.map((link) => (
                                // Above and right-aligned: the card clips anything that spills past
                                // its edge, and these buttons sit in its bottom-right corner, so a
                                // centred or lower tooltip was cut off.
                                <Tooltip
                                  key={link.url}
                                  title={`View on ${getPlatformName(link.platform)}`}
                                  side="top"
                                  align="end"
                                >
                                  <a
                                    href={link.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    aria-label={`View on ${getPlatformName(link.platform)}`}
                                    onClick={(e) => e.stopPropagation()}
                                    className="relative grid size-8 place-items-center rounded-full border border-border transition-colors hover:border-border-strong hover:bg-surface-muted"
                                  >
                                    <PlatformIcon
                                      platform={link.platform}
                                      sx={{ fontSize: 16, color: getPlatformColor(link.platform) }}
                                    />
                                    {/* The arrow says "opens the live post". */}
                                    <span className="absolute -bottom-1 -right-1 grid size-[15px] place-items-center rounded-full border border-border bg-surface text-text-muted">
                                      <OpenInNewIcon style={{ fontSize: 9 }} />
                                    </span>
                                  </a>
                                </Tooltip>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {post.status === PostStatus.PENDING_APPROVAL && (
                      <div className="mt-auto rounded-xl bg-warning-surface px-3.5 py-3">
                        <p className="flex items-center gap-1.5 text-xs font-semibold text-warning">
                          <PendingIcon style={{ fontSize: 15 }} />
                          Waiting for approval
                        </p>
                        <dl className="mt-2 space-y-1 text-[13px]">
                          <div className="flex gap-2">
                            <dt className="w-16 shrink-0 text-text-muted">From</dt>
                            <dd className="min-w-0 truncate font-medium text-text">
                              {[post.createdBy?.firstName, post.createdBy?.lastName]
                                .filter(Boolean)
                                .join(' ') ||
                                post.createdBy?.email ||
                                'A team member'}
                            </dd>
                          </div>
                          <div className="flex gap-2">
                            <dt className="w-16 shrink-0 text-text-muted">Goes out</dt>
                            <dd className="min-w-0 font-medium text-text">
                              {plannedTimeOf(post)
                                ? `${plannedTimeOf(post)!.toLocaleString([], {
                                    dateStyle: 'medium',
                                    timeStyle: 'short',
                                  })}, once approved`
                                : 'As soon as it is approved'}
                            </dd>
                          </div>
                        </dl>
                        {may('posts', 'approve') && (
                          <div className="mt-3 flex gap-2">
                            <Button
                              size="sm"
                              variant="primary"
                              className="flex-1"
                              loading={reviewingId === post.id}
                              disabled={reviewingId !== null}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleApprovePending(post);
                              }}
                            >
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              className="flex-1"
                              disabled={reviewingId !== null}
                              onClick={(e) => {
                                e.stopPropagation();
                                setRejectReason('');
                                setRejectingPost(post);
                              }}
                            >
                              Reject
                            </Button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Only where approval actually applies to this person: the workspace requires it,
                        its plan includes it, and they cannot publish on their own. Elsewhere
                        the button would send a post into a queue nobody reviews. */}
                    {post.status === PostStatus.DRAFT &&
                      may('posts', 'write') &&
                      approvalsApply &&
                      !may('posts', 'publish') && (
                      <div className="mt-auto border-t border-border pt-3">
                        <Button
                          fullWidth
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSubmitForApprovalClick(post.id);
                          }}
                        >
                          Submit for approval
                        </Button>
                      </div>
                    )}
                  </CardBody>
                </Card>
              </FadeIn>
            ))}
          </div>
        )}
      </div>

      <EditPublishedModal
        open={Boolean(editingLiveId)}
        postId={editingLiveId}
        onClose={() => setEditingLiveId(null)}
        onSaved={() => refetch()}
      />

      <RepostModal
        open={Boolean(repostingPost)}
        post={repostingPost}
        onClose={() => setRepostingPost(null)}
        onSuccess={({ postId: newPostId, mode }) => {
          refetch();
          if (mode === 'now' && newPostId) {
            router.push(`/posts/${newPostId}`);
          }
        }}
      />

      {/* A reason is required: the author reads it to know what to change. */}
      <Modal
        open={Boolean(rejectingPost)}
        onClose={() => reviewingId === null && setRejectingPost(null)}
        title="Reject this post"
        description="The author sees the reason, so say what needs changing."
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setRejectingPost(null)}
              disabled={reviewingId !== null}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleRejectPending}
              loading={reviewingId !== null}
              disabled={!rejectReason.trim()}
            >
              Reject
            </Button>
          </>
        }
      >
        <Textarea
          label="Reason"
          rows={3}
          value={rejectReason}
          onChange={(e) => setRejectReason(e.target.value)}
          placeholder="e.g. Please shorten the caption and add the product link"
        />
      </Modal>
    </>
  );
}

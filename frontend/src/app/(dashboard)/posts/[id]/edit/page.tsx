'use client';

import React, { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  IconButton,
  Input,
  Loading,
  Select,
  Textarea,
  Tooltip,
  cn,
} from '@/components/ui';
import {
  Save as SaveIcon,
  Send as SendIcon,
  ArrowBack as ArrowBackIcon,
  Close as CloseIcon,
  Tune as TuneIcon,
  CheckCircle as CheckCircleIcon,
} from '@/components/icons';
import dynamic from 'next/dynamic';

// Pulls in a canvas/WebCodecs pipeline that has no business running on the
// server, and that most visits to this page never open.
const MediaEditorDialog = dynamic(() => import('@/components/media/MediaEditorDialog'), {
  ssr: false,
});
const TimelineDialog = dynamic(() => import('@/components/media/TimelineDialog'), {
  ssr: false,
});
import api from '@/services/api';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';
import { SocialSetsBar } from '@/components/posts/SocialSetsBar';
import { THREAD_PLATFORMS, ThreadComposer } from '@/components/posts/ThreadComposer';
import { usePlanLimits } from '@/hooks/usePlanLimits';
import { useCanPublish } from '@/hooks/useCanPublish';
import { useNeedsApproval } from '@/hooks/useNeedsApproval';
import { usePublishNotifications } from '@/contexts/PublishNotificationsContext';
import { pasteTags } from '@/utils/pasteTags';
import { appendMissingTags, describeContentCuts, moveItem } from '@/lib/platformFit';
import { ContentCutsDialog } from '@/components/posts/ContentCutsDialog';
import { useContentCutsGate } from '@/components/posts/useContentCutsGate';
import { MediaOrderControls, useMediaReorder } from '@/components/media/MediaReorder';

interface SocialAccount {
  id: string;
  platform: string;
  accountName?: string;
}

const statusTone = (status: string): 'success' | 'danger' | 'info' | 'warning' | 'neutral' => {
  switch (status?.toLowerCase()) {
    case 'published':
      return 'success';
    case 'failed':
      return 'danger';
    case 'scheduled':
    case 'approved':
      return 'info';
    case 'pending_approval':
      return 'warning';
    default:
      return 'neutral';
  }
};

interface MusicTrack {
  id: string;
  title: string;
  artist: string | null;
  mood: string | null;
  license: string;
  attribution: string | null;
  isOwn: boolean;
}

interface VideoResult {
  message: string;
  videoUrl: string;
  durationSeconds: number;
  shortUrl: string | null;
  music: { title: string; artist: string | null; license: string; attribution: string | null } | null;
}

export default function EditPostPage() {
  const params = useParams();
  const router = useRouter();
  const { trackBackgroundPublish } = usePublishNotifications();
  const postId = params?.id as string;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Under review: saving only. Publishing is not offered until the account is approved.
  const canPublishPosts = useCanPublish();
  // Approvals on and this person cannot publish alone: a draft is submitted for approval,
  // and only an approved post can be published (the server enforces the same).
  const needsApproval = useNeedsApproval();
  // What the form held when it was last loaded or saved. Save is offered only while the
  // form differs from it, so it never looks like there is something to save when there isn't.
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [status, setStatus] = useState('');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);
  // Comma-separated in the field, an array on the post. Editing a post had no way to
  // reach either of these, though both are published.
  const [hashtags, setHashtags] = useState('');
  const { limits: planLimits, isActual: planKnown } = usePlanLimits();
  // Open until the real plan has arrived (the limits are a guess before then); the server enforces it.
  const canUseHashtags = !planKnown || planLimits.hasHashtags !== false;
  const [firstComment, setFirstComment] = useState('');
  const [threadEnabled, setThreadEnabled] = useState(false);
  const [threadParts, setThreadParts] = useState<string[]>([]);
  const [hashtagSets, setHashtagSets] = useState<{ id: string; name: string; hashtags: string[] }[]>([]);

  // Video generation. Only offered when the post has photographs to work from — TikTok
  // and YouTube reject anything that is not video, so this is what lets a post reach them.
  const [musicTracks, setMusicTracks] = useState<MusicTrack[]>([]);
  const [musicTrackId, setMusicTrackId] = useState('');
  const [videoSubtitle, setVideoSubtitle] = useState('');
  const [videoCta, setVideoCta] = useState('');
  const [rendering, setRendering] = useState(false);
  const [videoResult, setVideoResult] = useState<VideoResult | null>(null);
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([]);
  const [socialAccounts, setSocialAccounts] = useState<SocialAccount[]>([]);
  const [uploading, setUploading] = useState(false);
  // Which attachment the editor is open on, and the file it is working from.
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editingFile, setEditingFile] = useState<File | null>(null);
  const [timelineFiles, setTimelineFiles] = useState<File[]>([]);
  const [gatheringClips, setGatheringClips] = useState(false);

  useEffect(() => {
    if (postId) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postId]);

  /**
   * Add a saved set to whatever is already in the field.
   *
   * Merged rather than replaced, and deduped — the point of a set is that a tag reads the
   * same way every time, which pasting one in twice defeats.
   */
  const applyHashtagSet = (set: { id: string; hashtags: string[] }) => {
    const existing = hashtags
      .split(',')
      .map((tag) => tag.trim().replace(/^#/, ''))
      .filter(Boolean);

    const merged = [...existing];
    for (const tag of set.hashtags) {
      const clean = tag.replace(/^#/, '');
      if (!merged.some((one) => one.toLowerCase() === clean.toLowerCase())) merged.push(clean);
    }

    setHashtags(merged.join(', '));

    // Counted so the most useful sets rise to the top of the list.
    api.useHashtagSet(set.id).catch(() => undefined);
  };

  /**
   * Build the video, then reflect what came back.
   *
   * The post's media is replaced by the video server-side, so the local state has to
   * follow or the page would still show the stills that no longer belong to it.
   */
  const handleGenerateVideo = async () => {
    try {
      setRendering(true);
      setError('');
      setSuccess('');
      setVideoResult(null);

      const { data } = await api.generatePostVideo(postId, {
        musicTrackId: musicTrackId || undefined,
        subtitle: videoSubtitle.trim() || undefined,
        callToAction: videoCta.trim() || undefined,
      });

      setVideoResult(data);
      setMediaUrls([data.videoUrl]);
      setSuccess(data.message);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Could not build the video');
    } finally {
      setRendering(false);
    }
  };

  const load = async () => {
    try {
      setLoading(true);
      const [postRes, accountsRes] = await Promise.all([
        api.getPost(postId),
        api.getSocialAccounts(),
      ]);
      const post = postRes.data;
      setStatus(post.status || '');
      setTitle(post.title || '');
      setContent(post.content || '');
      setMediaUrls(post.mediaUrls || []);
      setHashtags((post.hashtags || []).join(', '));
      setFirstComment(post.firstComment || '');
      const savedThread: string[] = Array.isArray(post.metadata?.thread) ? post.metadata.thread : [];
      setThreadParts(savedThread);
      setThreadEnabled(savedThread.length > 0);
      // Map the post's existing platforms back to social account ids.
      const accountIds = (post.platforms || [])
        .map((p: any) => p.socialAccountId || p.socialAccount?.id)
        .filter(Boolean);
      setSelectedAccounts(accountIds);
      setSocialAccounts(accountsRes.data || []);
      setSavedKey(
        formKey({
          title: post.title || '',
          content: post.content || '',
          mediaUrls: post.mediaUrls || [],
          hashtags: (post.hashtags || []).join(', '),
          firstComment: post.firstComment || '',
          thread: savedThread,
          accounts: accountIds,
        }),
      );

      // The organization's saved sets, so tags can be picked rather than retyped. Not
      // worth failing the page for: without them the field still works.
      api
        .getHashtagSets()
        .then(({ data }) => setHashtagSets(data ?? []))
        .catch(() => setHashtagSets([]));

      // The music library. Absent, the section still works — the video is simply silent.
      api
        .getMusicTracks()
        .then(({ data }) => setMusicTracks(data ?? []))
        .catch(() => setMusicTracks([]));
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to load post');
    } finally {
      setLoading(false);
    }
  };

  const formKey = (form: {
    title: string;
    content: string;
    mediaUrls: string[];
    hashtags: string;
    firstComment: string;
    thread: string[];
    accounts: string[];
  }) => JSON.stringify({ ...form, accounts: [...form.accounts].sort() });

  const currentKey = formKey({
    title,
    content,
    mediaUrls,
    hashtags,
    firstComment,
    thread: threadEnabled ? threadParts.map((p) => p.trim()).filter(Boolean) : [],
    accounts: selectedAccounts,
  });
  const hasChanges = savedKey !== null && currentKey !== savedKey;

  const toggleAccount = (id: string) => {
    setSelectedAccounts((prev) =>
      prev.includes(id) ? prev.filter((a) => a !== id) : [...prev, id],
    );
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setUploading(true);
      setError('');
      const res = await api.uploadMedia(file);
      const url = res.data.url || res.data.fileUrl;
      if (url) setMediaUrls((prev) => [...prev, url]);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to upload media');
    } finally {
      setUploading(false);
    }
  };

  /**
   * Open the editor on an attachment that is already stored.
   *
   * The editor works on a File, not a URL — it decodes frames in the browser — so
   * the stored file is fetched back first. That is a download the create page does
   * not need, because there the file has never left the machine.
   */
  const handleEditMedia = async (index: number) => {
    const url = mediaUrls[index];
    if (!url) return;

    try {
      setError('');
      const response = await api.fetchMediaBlob(url);
      const blob: Blob = response.data;
      const name = decodeURIComponent((url.split('/').pop() || 'media').split('?')[0]);

      setEditingIndex(index);
      setEditingFile(new File([blob], name, { type: blob.type }));
    } catch {
      setError('That file could not be opened for editing. Try re-uploading it.');
    }
  };

  /** Put the edited file back where the original was, keeping its position. */
  const handleEditedMedia = async (file: File) => {
    const index = editingIndex;
    setEditingIndex(null);
    setEditingFile(null);

    if (index === null) return;

    try {
      setUploading(true);
      const res = await api.uploadMedia(file);
      const url = res.data.url || res.data.fileUrl;

      // Replaced in place rather than appended: an edit that leaves the original
      // behind means publishing both.
      if (url) setMediaUrls(prev => prev.map((existing, i) => (i === index ? url : existing)));
    } catch (err: any) {
      setError(err.response?.data?.message || 'The edited file could not be saved.');
    } finally {
      setUploading(false);
    }
  };

  /** Which of the attached files are video, by extension — all we have is URLs. */
  const videoUrls = mediaUrls.filter((url) =>
    /\.(mp4|mov|webm|m4v|avi)(\?|$)/i.test(url),
  );

  /**
   * Pull every attached clip back before the timeline can arrange them.
   *
   * Unlike the create page, nothing here is a File — the post holds URLs, and
   * joining needs the bytes. They come through the backend because storage is a
   * different origin with no CORS headers, and they come sequentially rather
   * than all at once: several videos fetched in parallel is the kind of thing
   * that stalls a phone connection completely.
   */
  const openTimeline = async () => {
    setGatheringClips(true);
    setError('');

    try {
      const files: File[] = [];

      for (const url of videoUrls) {
        const response = await api.fetchMediaBlob(url);
        const name = decodeURIComponent((url.split('/').pop() || 'clip.mp4').split('?')[0]);
        files.push(new File([response.data], name, { type: response.data.type || 'video/mp4' }));
      }

      setTimelineFiles(files);
    } catch {
      setError('Those clips could not be opened for joining. Try re-uploading them.');
    } finally {
      setGatheringClips(false);
    }
  };

  const handleSave = async () => {
    if (!content.trim()) {
      setError('Content cannot be empty.');
      return;
    }
    try {
      setSaving(true);
      setError('');
      setSuccess('');
      const saved = await api.updatePost(postId, {
        title: title || undefined,
        content,
        mediaUrls,
        // Stored without the leading #, which is added back when the post is composed.
        hashtags: hashtags
          .split(',')
          .map((tag) => tag.trim().replace(/^#/, ''))
          .filter(Boolean),
        firstComment: firstComment.trim() || null,
        thread: threadEnabled ? threadParts.map((p) => p.trim()).filter(Boolean) : [],
        platforms: selectedAccounts,
      });
      setSavedKey(currentKey);

      // Changing an approved or scheduled post puts it back in front of the approvers,
      // so say so rather than let it quietly stop being scheduled.
      const newStatus = saved.data?.status;
      if (
        newStatus?.toLowerCase() === 'pending_approval' &&
        status?.toLowerCase() !== 'pending_approval'
      ) {
        setStatus(newStatus);
        setSuccess(
          'Post saved. Because you changed it, it has been sent back for approval and will not go out until it is approved again.',
        );
      } else {
        setSuccess('Post saved.');
        setTimeout(() => setSuccess(''), 3000);
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to save post');
    } finally {
      setSaving(false);
    }
  };

  /** Save the edits, then send the draft to the approvers' queue. */
  const handleSubmitForApproval = async () => {
    try {
      setPublishing(true);
      setError('');
      setSuccess('');
      await api.updatePost(postId, {
        title: title || undefined,
        content,
        mediaUrls,
        hashtags: hashtags
          .split(',')
          .map((tag) => tag.trim().replace(/^#/, ''))
          .filter(Boolean),
        firstComment: firstComment.trim() || null,
        thread: threadEnabled ? threadParts.map((p) => p.trim()).filter(Boolean) : [],
        platforms: selectedAccounts,
      });
      setSavedKey(currentKey);
      await api.submitForApproval(postId);
      setStatus('pending_approval');
      setSuccess('Submitted for approval.');
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to submit the post for approval');
    } finally {
      setPublishing(false);
    }
  };

  const handlePublishNow = async () => {
    try {
      setPublishing(true);
      setError('');
      setSuccess('');
      // Save edits first so we publish the latest content.
      await api.updatePost(postId, {
        title: title || undefined,
        content,
        mediaUrls,
        // Stored without the leading #, which is added back when the post is composed.
        hashtags: hashtags
          .split(',')
          .map((tag) => tag.trim().replace(/^#/, ''))
          .filter(Boolean),
        firstComment: firstComment.trim() || null,
        thread: threadEnabled ? threadParts.map((p) => p.trim()).filter(Boolean) : [],
        platforms: selectedAccounts,
      });
      setSavedKey(currentKey); // saved by the call above
      const res = await api.publishPostNow(postId, { background: true });
      const data = res.data || {};
      if (data.queued) {
        trackBackgroundPublish({
          postId,
          postTitle: title.trim() || content.slice(0, 60) || 'Post',
          channels: data.channels || [],
        });
        router.push(`/posts/${postId}`);
        return;
      }
      if (data.failed > 0 && data.success === 0) {
        setError(`Publishing failed on all ${data.failed} platform(s).`);
      } else if (data.failed > 0) {
        setSuccess(`Published to ${data.success} platform(s); ${data.failed} failed.`);
      } else {
        setSuccess(`Published to ${data.success} platform(s).`);
      }
      if (data.post?.status) setStatus(data.post.status);
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to publish post');
    } finally {
      setPublishing(false);
    }
  };

  /**
   * What each selected platform will cut (extra media, hashtags past five on
   * Instagram and TikTok, an over-long caption), checked before Save, Submit and
   * Publish. The caption is checked as published: content plus the hashtags not
   * already typed into it.
   */
  const hashtagList = hashtags
    .split(',')
    .map((tag) => tag.trim().replace(/^#+/, ''))
    .filter(Boolean)
    .map((tag) => `#${tag}`);
  const contentCuts = describeContentCuts(
    selectedAccounts
      .map((id) => socialAccounts.find((account) => account.id === id))
      .filter((account): account is SocialAccount => Boolean(account))
      .map((account) => ({
        platform: account.platform,
        accountName: account.accountName,
        caption: appendMissingTags(content, hashtagList),
      })),
    mediaUrls.length,
  );
  const { gate: confirmCuts, dialogProps: cutsDialogProps } = useContentCutsGate(contentCuts);
  const chosenAccounts = selectedAccounts
    .map((id) => socialAccounts.find((account) => account.id === id))
    .filter((account): account is SocialAccount => Boolean(account));
  const isThreadPlatform = (platform: string) => (THREAD_PLATFORMS as readonly string[]).includes(platform);
  const threadAccounts = chosenAccounts
    .filter((account) => isThreadPlatform(account.platform))
    .map((account) => ({ platform: account.platform, accountName: account.accountName || "" }));
  const nonThreadNetworks = Array.from(
    new Set(chosenAccounts.filter((account) => !isThreadPlatform(account.platform)).map((account) => getPlatformName(account.platform))),
  );

  /** Platforms publish media in this order, and drop what is past their limit from the end. */
  const handleMoveMedia = (from: number, to: number) =>
    setMediaUrls((prev) => moveItem(prev, from, to));
  const mediaReorder = useMediaReorder(handleMoveMedia);

  if (loading) {
    return (
      <>
        <div className="flex min-h-[60vh] items-center justify-center">
          <Loading />
        </div>
      </>
    );
  }

  const alreadyPublished = status?.toLowerCase() === 'published';

  // Why Publish Now is unavailable, in the words of the thing to fix.
  const publishBlockedReason = alreadyPublished
    ? 'This post has already been published.'
    : socialAccounts.length === 0
      ? 'Connect a social account before publishing.'
      : selectedAccounts.length === 0
        ? 'Choose at least one platform to publish to.'
        : null;


  return (
    <>
      <div className="w-full">
        {/* Pinned under the app bar, as on Create Post, so Save and Publish stay in reach
            while the form scrolls, with the reason one is disabled just under them. */}
        <div className="sticky top-16 z-20 -mx-4 mb-4 bg-canvas px-4 pb-3 pt-1 sm:-mx-6 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <IconButton label="Back to posts" onClick={() => router.push('/posts')}>
                <ArrowBackIcon fontSize="small" />
              </IconButton>
              <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Edit Post</h1>
              {status && (
                <Badge tone={statusTone(status)}>{status.replace('_', ' ').toUpperCase()}</Badge>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                icon={<SaveIcon fontSize="small" />}
                onClick={() => confirmCuts(handleSave)}
                loading={saving}
                disabled={publishing || !hasChanges}
              >
                Save
              </Button>
              {/* A disabled button with no reason beside it reads as broken. */}
              {canPublishPosts && needsApproval && status?.toLowerCase() === 'draft' && (
                <Button
                  variant="primary"
                  icon={<SendIcon fontSize="small" />}
                  onClick={() => confirmCuts(handleSubmitForApproval)}
                  loading={publishing}
                  disabled={saving || selectedAccounts.length === 0 || !content.trim()}
                >
                  Submit for approval
                </Button>
              )}
              {canPublishPosts && (!needsApproval || status?.toLowerCase() === 'approved') && (
              <Tooltip title={publishBlockedReason || ''}>
                <Button
                  variant="primary"
                  icon={<SendIcon fontSize="small" />}
                  onClick={() => confirmCuts(handlePublishNow)}
                  loading={publishing}
                  disabled={saving || !!publishBlockedReason}
                >
                  {alreadyPublished ? 'Already Published' : 'Publish Now'}
                </Button>
              </Tooltip>
              )}
            </div>
          </div>
          {canPublishPosts && publishBlockedReason && !alreadyPublished && (
            <p className="mt-2 text-xs text-text-muted">{publishBlockedReason}</p>
          )}
        </div>

        {error && (
          <Alert tone="danger" className="mb-6">
            {error}
          </Alert>
        )}
        {success && (
          <Alert tone="success" className="mb-6">
            {success}
          </Alert>
        )}

        <Card>
          <CardBody className="flex flex-col gap-5">
            {/* Where it goes first: it decides what the rest has to fit (length,
                media). Chips, the same as the composer. */}
            <div>
              <p className="mb-2 text-[13px] font-medium text-text">Social accounts</p>
              {socialAccounts.length === 0 ? (
                <p className="text-sm text-text-muted">No connected social accounts.</p>
              ) : (
                <>
                <SocialSetsBar
                  accounts={socialAccounts.map((acc) => ({ id: acc.id, platform: acc.platform, accountName: acc.accountName || getPlatformName(acc.platform) }))}
                  selected={selectedAccounts}
                  onSelect={setSelectedAccounts}
                />
                <div className="flex flex-wrap gap-2">
                  {socialAccounts.map((acc) => {
                    const selected = selectedAccounts.includes(acc.id);
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        aria-pressed={selected}
                        title={getPlatformName(acc.platform)}
                        onClick={() => toggleAccount(acc.id)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] transition-colors',
                          selected
                            ? 'border-brand bg-brand/10 font-medium text-text'
                            : 'border-border text-text-muted hover:bg-surface-sunken',
                        )}
                      >
                        <PlatformIcon
                          platform={acc.platform}
                          sx={{
                            fontSize: 16,
                            color: getPlatformColor(acc.platform),
                            ...(!selected && { filter: 'grayscale(1)', opacity: 0.6 }),
                          }}
                        />
                        {acc.accountName || getPlatformName(acc.platform)}
                        {selected && <CheckCircleIcon sx={{ fontSize: 14 }} className="text-brand" />}
                      </button>
                    );
                  })}
                </div>
                </>
              )}
            </div>

            <div>
              <Textarea
                label="Content"
                rows={5}
                value={content}
                onChange={(e) => setContent(e.target.value)}
              />
              <ThreadComposer
                accounts={threadAccounts}
                caption={content}
                onCaptionChange={setContent}
                parts={threadParts}
                onPartsChange={setThreadParts}
                enabled={threadEnabled}
                onEnabledChange={setThreadEnabled}
                otherNetworks={nonThreadNetworks}
              />
            </div>

            <div>
              <p className="mb-2 text-sm font-semibold text-text">Media</p>
              {mediaUrls.length > 0 && (
                <div className="mb-3 flex flex-wrap gap-2">
                  {mediaUrls.map((url, i) => (
                    <div
                      key={`${url}-${i}`}
                      {...mediaReorder.itemProps(i, mediaUrls.length > 1)}
                      className={cn('relative rounded-lg', mediaReorder.itemClassName(i, mediaUrls.length > 1))}
                    >
                      <MediaThumbnail
                        url={url}
                        onRemove={() => setMediaUrls((prev) => prev.filter((_, idx) => idx !== i))}
                        onEdit={() => handleEditMedia(i)}
                      />
                      <MediaOrderControls index={i} count={mediaUrls.length} onMove={handleMoveMedia} />
                    </div>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <label
                  className={`inline-flex cursor-pointer items-center rounded-[8px] border border-border bg-surface px-3 py-1.5 text-[13px] font-medium text-text transition-colors hover:bg-surface-muted ${
                    uploading ? 'pointer-events-none opacity-50' : ''
                  }`}
                >
                  {uploading ? 'Uploading...' : 'Add media'}
                  <input type="file" hidden onChange={handleUpload} />
                </label>

                {videoUrls.length > 1 && (
                  <Button
                    size="sm"
                    disabled={uploading || gatheringClips}
                    onClick={openTimeline}
                  >
                    {gatheringClips
                      ? 'Fetching clips…'
                      : `Join ${videoUrls.length} clips into one video`}
                  </Button>
                )}
              </div>
            </div>

            {/* Turning the photographs into a video.
                Shown only when there is something to work from: TikTok and YouTube
                reject anything that is not video, so for those platforms this is the
                difference between a post that can publish and one that cannot. */}
            {mediaUrls.filter((url) => !/\.(mp4|mov|webm|m4v)(\?|$)/i.test(url)).length >= 2 && (
              <>
                <hr className="border-border" />

                <div>
                  <p className="mb-1 text-sm font-semibold text-text">Make a video</p>
                  <p className="text-xs text-text-muted">
                    Builds a vertical slideshow from the photos above — a slow pan across
                    each, the title and a call to action. TikTok and YouTube Shorts only
                    accept video, so this is what lets the post reach them.
                  </p>

                  <div className="mt-4 flex flex-col gap-4">
                    <Select
                      label="Music"
                      value={musicTrackId}
                      onChange={(e) => setMusicTrackId(e.target.value)}
                      hint={
                        musicTracks.length
                          ? 'Optional. The licence is shown so it can be checked before publishing.'
                          : 'No tracks yet — the video will be silent. Add music under Sources.'
                      }
                    >
                      <option value="">No music</option>
                      {musicTracks.map((track) => (
                        <option key={track.id} value={track.id}>
                          {track.title}
                          {track.artist ? ` — ${track.artist}` : ''}
                          {track.mood ? ` · ${track.mood}` : ''}
                          {` · ${track.license}`}
                        </option>
                      ))}
                    </Select>

                    <div className="flex flex-col gap-4 sm:flex-row">
                      <Input
                        fieldClassName="flex-1"
                        label="Subtitle"
                        placeholder="Tripureshwor, Kathmandu"
                        value={videoSubtitle}
                        onChange={(e) => setVideoSubtitle(e.target.value)}
                        hint="Under the title. Usually where it is."
                      />
                      <Input
                        fieldClassName="flex-1"
                        label="Call to action"
                        placeholder="Book on TheNimto"
                        value={videoCta}
                        onChange={(e) => setVideoCta(e.target.value)}
                        hint="On the button, above the post's tracked short link."
                      />
                    </div>

                    <div className="flex items-center gap-4">
                      <Button onClick={handleGenerateVideo} loading={rendering}>
                        {rendering ? 'Rendering…' : 'Generate video'}
                      </Button>
                      {rendering && (
                        <span className="text-xs text-text-muted">A few seconds per photo.</span>
                      )}
                    </div>

                    {videoResult && (
                      <div>
                        <video
                          src={videoResult.videoUrl}
                          controls
                          className="w-[220px] rounded-lg bg-black"
                        />
                        <p className="mt-2 text-xs text-text-muted">
                          {videoResult.durationSeconds}s
                          {videoResult.shortUrl ? ` · links to ${videoResult.shortUrl}` : ''}
                        </p>
                        {/* A licence that needs a credit is only useful if it is seen
                            before the video goes out. */}
                        {videoResult.music?.attribution && (
                          <Alert tone="info" className="mt-2">
                            Credit required for “{videoResult.music.title}”:{' '}
                            {videoResult.music.attribution}
                          </Alert>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}

            <Input
              label="Title (optional)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            {hashtagSets.length > 0 && (
              <div>
                <p className="text-xs text-text-muted">Saved sets</p>
                <div className="mt-1 flex flex-wrap gap-2">
                  {hashtagSets.map((set) => (
                    <button
                      key={set.id}
                      type="button"
                      onClick={() => applyHashtagSet(set)}
                      className="rounded-full border border-border px-3 py-1 text-[13px] text-text transition-colors hover:border-brand hover:text-brand"
                    >
                      {set.name} ({set.hashtags.length})
                    </button>
                  ))}
                </div>
              </div>
            )}

            <Input
              label="Hashtags"
              value={hashtags}
              onChange={(e) => setHashtags(e.target.value)}
                  onPaste={(e) => pasteTags(e, setHashtags)}
              placeholder="weddingvenuenepal, kathmanduwedding, thenimto"
              // Closed on a plan without the feature, the same as the composer.
              // An existing post's tags stay in the field so nothing is lost
              // from view — they simply cannot be edited.
              disabled={!canUseHashtags}
              hint={
                canUseHashtags
                  ? 'Comma separated. The # is added for you, and these are appended when the post is composed.'
                  : 'Hashtags are not included in your plan.'
              }
            />

            <Textarea
              label="First comment (optional)"
              rows={2}
              value={firstComment}
              onChange={(e) => setFirstComment(e.target.value)}
              placeholder="Tag the venue and put the long hashtag list here."
              hint="Posted as a comment straight after publishing. Keeps a wall of hashtags out of the caption without losing their reach — the usual practice on Instagram."
            />
          </CardBody>
        </Card>

        <TimelineDialog
          open={timelineFiles.length >= 2}
          files={timelineFiles}
          onCancel={() => setTimelineFiles([])}
          onDone={async (joined) => {
            setTimelineFiles([]);
            try {
              setUploading(true);
              const res = await api.uploadMedia(joined);
              const url = res.data.url || res.data.fileUrl;
              // The clips are replaced by the sequence, not added to: leaving
              // the originals attached means publishing the parts and the whole.
              if (url) {
                setMediaUrls((prev) => [...prev.filter((u) => !videoUrls.includes(u)), url]);
              }
            } catch (err: any) {
              setError(err.response?.data?.message || 'The joined video could not be saved.');
            } finally {
              setUploading(false);
            }
          }}
        />

        <ContentCutsDialog {...cutsDialogProps} />

        <MediaEditorDialog
          open={editingIndex !== null && editingFile !== null}
          file={editingFile}
          onCancel={() => {
            setEditingIndex(null);
            setEditingFile(null);
          }}
          onSave={handleEditedMedia}
        />
      </div>
    </>
  );
}

/**
 * One attached file, shown as what it is.
 *
 * Uploaded names arrive percent-encoded from the storage URL, so a WhatsApp
 * photo read as "WhatsApp%20Image%202025-" — encoding leaking into the interface.
 * Images get a thumbnail instead of a name, because recognising a picture at a
 * glance is the whole reason to show it.
 */
function MediaThumbnail({
  url,
  onRemove,
  onEdit,
}: {
  url: string;
  onRemove: () => void;
  /** Omitted for attachments there is nothing to edit — a PDF, say. */
  onEdit?: () => void;
}) {
  const fileName = (() => {
    const last = url.split('/').pop() || 'attachment';
    try {
      return decodeURIComponent(last);
    } catch {
      // A name containing a stray % is not valid encoding. Show it as it is.
      return last;
    }
  })();

  const isImage = /\.(png|jpe?g|gif|webp|avif|bmp|svg)(\?|$)/i.test(url);
  const isVideo = /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url);

  if (!isImage && !isVideo) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-border px-3 py-1 text-[13px] text-text">
        {fileName}
        <IconButton label={`Remove ${fileName}`} className="h-5 w-5" onClick={onRemove}>
          <CloseIcon style={{ fontSize: 14 }} />
        </IconButton>
      </span>
    );
  }

  return (
    <div className="relative size-24 overflow-hidden rounded-lg border border-border bg-surface-muted">
      {isImage ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={fileName} draggable={false} className="block size-full object-cover" />
      ) : (
        <video src={url} className="block size-full object-cover" />
      )}

      {onEdit && (
        <Tooltip title={`Edit ${fileName}`}>
          <IconButton
            label={`Edit ${fileName}`}
            onClick={onEdit}
            className="absolute left-0.5 top-0.5 h-6 w-6 bg-black/55 text-white hover:bg-black/75 hover:text-white"
          >
            <TuneIcon style={{ fontSize: 16 }} />
          </IconButton>
        </Tooltip>
      )}

      <Tooltip title={fileName}>
        <IconButton
          label={`Remove ${fileName}`}
          onClick={onRemove}
          className="absolute right-0.5 top-0.5 h-6 w-6 bg-black/55 text-white hover:bg-black/75 hover:text-white"
        >
          <CloseIcon style={{ fontSize: 16 }} />
        </IconButton>
      </Tooltip>
    </div>
  );
}

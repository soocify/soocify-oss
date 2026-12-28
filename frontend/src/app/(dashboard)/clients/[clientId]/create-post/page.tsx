'use client';

import React, { useState, useEffect } from 'react';
import dynamic from 'next/dynamic';
import toast from '@/utils/toast';

// Both pull in a canvas and wasm pipeline that has no business on the server,
// and that most visits to this page never open.
const MediaEditorDialog = dynamic(() => import('@/components/media/MediaEditorDialog'), {
  ssr: false,
});
const TimelineDialog = dynamic(() => import('@/components/media/TimelineDialog'), {
  ssr: false,
});
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  Checkbox,
  IconButton,
  Input,
  Loading,
  Modal,
  Textarea,
} from '@/components/ui';
import {
  ArrowBack as ArrowBackIcon,
  Image as ImageIcon,
  Send as SendIcon,
  Schedule as ScheduleIcon,
  Visibility as VisibilityIcon,
  Facebook as FacebookIcon,
  Instagram as InstagramIcon,
  Twitter as TwitterIcon,
  LinkedIn as LinkedInIcon,
  YouTube as YouTubeIcon,
  VideoLibrary as TikTokIcon,
  Close as CloseIcon,
  CloudUpload as CloudUploadIcon,
  VideoFile as VideoFileIcon,
  Tag as TagIcon,
  ExpandMore as ExpandMoreIcon,
  Settings as SettingsIcon,
} from '@/components/icons';
import { useRouter, useParams } from 'next/navigation';
import api from '@/services/api';
import HashtagSetChips from '@/components/post/HashtagSetChips';
import HashtagSetSaver from '@/components/post/HashtagSetSaver';
import { usePermissions } from '@/hooks/usePermissions';
import { usePlanLimits } from '@/hooks/usePlanLimits';
import { SocialMediaPreview } from '@/components/post/SocialMediaPreviews';
import { ContentType } from '@/types/post';
import { getSupportedPlatforms } from '@/config/platformSupport';
import { PLATFORMS, getPlatformIcon } from '@/config/platforms';

// Both maps come from the shared channel catalogue, so a channel added there is
// immediately selectable here with the right mark and colour.
const platformIcons = Object.fromEntries(
  PLATFORMS.map(platform => [platform.id, getPlatformIcon(platform.id)]),
) as Record<string, React.ComponentType<any>>;

const platformColors = Object.fromEntries(
  PLATFORMS.map(platform => [platform.id, platform.color]),
) as Record<string, string>;

interface PlatformContent {
  [platform: string]: string;
}

export default function CreatePostPage() {
  const router = useRouter();
  const params = useParams();
  const [loading, setLoading] = useState(false);
  const [socialAccounts, setSocialAccounts] = useState<any[]>([]);
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([]);
  const [content, setContent] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaType, setMediaType] = useState<'image' | 'video' | null>(null);
  const [uploading, setUploading] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [posting, setPosting] = useState(false);
  const [hashtags, setHashtags] = useState<string[]>([]);
  const [hashtagInput, setHashtagInput] = useState('');

  // Saved sets: this client's own, plus the agency-wide ones.
  type SavedSet = { id: string; name: string; hashtags: string[]; clientId: string | null; isOverPlanLimit?: boolean };
  const { can } = usePermissions();
  const { limits: planLimits, isActual: planKnown } = usePlanLimits();
  const canUseHashtags = !planKnown || planLimits.hasHashtags !== false;
  const [hashtagSets, setHashtagSets] = useState<SavedSet[]>([]);

  const loadHashtagSets = async () => {
    try {
      const res = await api.getHashtagSets();
      setHashtagSets(
        (res.data || []).filter((set: SavedSet) => !set.clientId || set.clientId === params.clientId),
      );
    } catch {
      setHashtagSets([]);
    }
  };

  useEffect(() => {
    if (canUseHashtags) loadHashtagSets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.clientId, canUseHashtags]);

  const bare = (tag: string) => tag.replace(/^#+/, '').toLowerCase();

  const applyHashtagSet = (set: { id: string; hashtags: string[] }) => {
    const have = new Set(hashtags.map(bare));
    const added = set.hashtags.filter((tag) => !have.has(bare(tag))).map((tag) => `#${bare(tag)}`);
    setHashtags([...hashtags, ...added]);
    api.useHashtagSet(set.id).catch(() => undefined);
  };
  const [platformSpecificContent, setPlatformSpecificContent] = useState<PlatformContent>({});
  const [customizePerPlatform, setCustomizePerPlatform] = useState(false);
  const [showScheduleDialog, setShowScheduleDialog] = useState(false);
  const [scheduleDate, setScheduleDate] = useState('');
  const [scheduleTime, setScheduleTime] = useState('');
  const [scheduling, setScheduling] = useState(false);
  const [editing, setEditing] = useState(false);
  const [timelineFiles, setTimelineFiles] = useState<File[]>([]);

  useEffect(() => {
    fetchSocialAccounts();
  }, [params.clientId]);

  const fetchSocialAccounts = async () => {
    try {
      setLoading(true);
      const response = await api.getSocialAccountsByClient(params.clientId as string);
      setSocialAccounts(response.data || []);
    } catch (error) {
      console.error('Failed to fetch social accounts:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleAccountToggle = (accountId: string) => {
    setSelectedAccounts(prev =>
      prev.includes(accountId)
        ? prev.filter(id => id !== accountId)
        : [...prev, accountId]
    );
  };

  // The effective content type is derived from the uploaded media (image/video),
  // or text when there's none. Used to filter which accounts can be posted to.
  const contentTypeFor = (mt: 'image' | 'video' | null): ContentType =>
    mt === 'image' ? ContentType.IMAGE : mt === 'video' ? ContentType.VIDEO : ContentType.TEXT;

  // Drop any selected accounts whose platform can't publish the given content type.
  const pruneAccountsForType = (ct: ContentType) => {
    const allowed = getSupportedPlatforms(ct);
    setSelectedAccounts(prev =>
      prev.filter(id => {
        const acc = socialAccounts.find(a => a.id === id);
        return acc && allowed.includes(acc.platform);
      }),
    );
  };

  const handleSelectAll = () => {
    const allowed = getSupportedPlatforms(contentTypeFor(mediaType));
    const selectable = socialAccounts.filter(a => allowed.includes(a.platform));
    if (selectable.length > 0 && selectedAccounts.length === selectable.length) {
      setSelectedAccounts([]);
    } else {
      setSelectedAccounts(selectable.map(acc => acc.id));
    }
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    // Determine media type
    const type = file.type.startsWith('image/') ? 'image' : 'video';
    setMediaType(type);
    setMediaFile(file);
    // Uploading media narrows the compatible platforms — drop any now-invalid picks.
    pruneAccountsForType(contentTypeFor(type));

    try {
      setUploading(true);
      const response = await api.uploadMedia(file);
      setMediaUrl(response.data.url);
    } catch (error) {
      console.error('Failed to upload media:', error);
      toast.error('Failed to upload media. Please try again.');
    } finally {
      setUploading(false);
    }
  };

  /**
   * Replace whatever is attached with a file produced by the editor.
   *
   * The edited file is uploaded and the old URL simply dropped: the point of an
   * edit is that the edited version is the one that publishes, and keeping both
   * means someone eventually attaches the wrong one.
   */
  const acceptEditedMedia = async (file: File) => {
    const type = file.type.startsWith('image/') ? 'image' : 'video';

    try {
      setUploading(true);
      const response = await api.uploadMedia(file);
      setMediaFile(file);
      setMediaType(type);
      setMediaUrl(response.data.url || response.data.fileUrl || '');
      pruneAccountsForType(contentTypeFor(type));
    } catch (error) {
      console.error('Failed to upload the edited media:', error);
      toast.error('The edited file could not be saved. Please try again.');
    } finally {
      setUploading(false);
    }
  };

  /**
   * The File the editor needs.
   *
   * Held in state from the upload, but gone after a reload — so it is fetched
   * back through the backend, which is also the only way to read it at all:
   * storage is a different origin and answers no CORS headers, so a direct
   * fetch is refused even though the same URL renders fine in an <img>.
   */
  const fileForEditing = async (): Promise<File | null> => {
    if (mediaFile) return mediaFile;
    if (!mediaUrl) return null;

    try {
      const response = await api.fetchMediaBlob(mediaUrl);
      const name = decodeURIComponent((mediaUrl.split('/').pop() || 'media').split('?')[0]);
      return new File([response.data], name, { type: response.data.type });
    } catch {
      return null;
    }
  };

  const handleRemoveMedia = () => {
    setMediaFile(null);
    setMediaUrl('');
    setMediaType(null);
    // Back to a text post — text-only platforms become valid again; no pruning needed
    // beyond removing accounts that only supported media (handled by re-filtering).
    pruneAccountsForType(ContentType.TEXT);
  };

  const handleAddHashtag = () => {
    const tag = hashtagInput.trim();
    if (tag && !hashtags.includes(tag)) {
      const formattedTag = tag.startsWith('#') ? tag : `#${tag}`;
      setHashtags([...hashtags, formattedTag]);
      setHashtagInput('');
    }
  };

  const handleRemoveHashtag = (tag: string) => {
    setHashtags(hashtags.filter(h => h !== tag));
  };

  const handleHashtagKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddHashtag();
    }
  };

  const handlePlatformContentChange = (platform: string, content: string) => {
    setPlatformSpecificContent(prev => ({
      ...prev,
      [platform]: content
    }));
  };

  const getContentForPlatform = (platform: string) => {
    if (customizePerPlatform && platformSpecificContent[platform]) {
      return platformSpecificContent[platform];
    }
    return content;
  };

  const getFullContentWithHashtags = (platformContent: string) => {
    if (hashtags.length === 0) return platformContent;
    return `${platformContent}\n\n${hashtags.join(' ')}`;
  };

  const handlePost = async () => {
    if (!content.trim() || selectedAccounts.length === 0) {
      toast.warning('Please enter content and select at least one account');
      return;
    }

    try {
      setPosting(true);

      // Prepare content with hashtags for each account
      const finalContent = getFullContentWithHashtags(content);

      const response = await api.postToSocialAccounts({
        accountIds: selectedAccounts,
        content: finalContent,
        mediaUrls: mediaUrl ? [mediaUrl] : undefined,
        organizationId: params.clientId as string,
      });

      const results = response.data.results;
      const successful = results.filter((r: any) => r.success).length;
      const failed = results.filter((r: any) => !r.success).length;

      if (failed === 0) {
        toast.success(`Successfully posted to all ${successful} accounts!`);
        router.push(`/clients/${params.clientId}`);
      } else {
        toast.warning(`Posted to ${successful} accounts. ${failed} failed.`);
        console.log('Posting results:', results);
      }
    } catch (error) {
      console.error('Failed to post:', error);
      toast.error('Failed to post content. Please try again.');
    } finally {
      setPosting(false);
    }
  };

  const handleSchedulePost = async () => {
    if (!content.trim() || selectedAccounts.length === 0) {
      toast.warning('Please enter content and select at least one account');
      return;
    }

    if (!scheduleDate || !scheduleTime) {
      toast.warning('Please select both date and time for scheduling');
      return;
    }

    try {
      setScheduling(true);

      // Combine date and time into a proper ISO string
      // Add seconds to the time if not present
      const timeWithSeconds = scheduleTime.includes(':') && scheduleTime.split(':').length === 2
        ? `${scheduleTime}:00`
        : scheduleTime;

      const scheduledDateTime = new Date(`${scheduleDate}T${timeWithSeconds}`);

      // Check if the date is valid
      if (isNaN(scheduledDateTime.getTime())) {
        toast.warning('Invalid date or time selected');
        return;
      }

      // Check if scheduled time is in the future
      if (scheduledDateTime <= new Date()) {
        toast.warning('Scheduled time must be in the future');
        return;
      }

      // Prepare full content with hashtags
      const finalContent = getFullContentWithHashtags(content);

      // Get array of platform IDs (social account IDs)
      const platformIds = selectedAccounts;

      // Format the ISO string properly
      const scheduledForISO = scheduledDateTime.toISOString();

      const postData: any = {
        title: content.substring(0, 50) || 'Scheduled Post', // First 50 chars as title
        content: finalContent,
        clientId: params.clientId as string,
        scheduledFor: scheduledForISO,
        platforms: platformIds, // Array of social account IDs
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };

      // Only add optional fields if they exist
      if (mediaUrl) {
        postData.mediaUrls = [mediaUrl];
      }

      if (mediaType) {
        postData.contentType = mediaType.toLowerCase(); // Use lowercase to match backend enum
      }

      console.log('Scheduling post with data:', JSON.stringify(postData, null, 2));

      const response = await api.schedulePost(postData);

      toast.success('Post scheduled successfully!');
      setShowScheduleDialog(false);
      router.push(`/clients/${params.clientId}`);
    } catch (error: any) {
      console.error('Failed to schedule post:', error);
      toast.error(error.response?.data?.message || 'Failed to schedule post. Please try again.');
    } finally {
      setScheduling(false);
    }
  };

  const handleOpenScheduleDialog = () => {
    // Set default to tomorrow at current time
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const dateStr = tomorrow.toISOString().split('T')[0];
    const timeStr = new Date().toTimeString().slice(0, 5);

    setScheduleDate(dateStr);
    setScheduleTime(timeStr);
    setShowScheduleDialog(true);
  };

  const renderPreview = (platform: string) => {
    // Get the account details for this platform
    const account = socialAccounts.find(
      acc => acc.platform === platform && selectedAccounts.includes(acc.id)
    );

    const platformContent = getContentForPlatform(platform);
    const fullContent = getFullContentWithHashtags(platformContent);

    return (
      <SocialMediaPreview
        key={platform}
        platform={platform}
        content={fullContent}
        mediaUrl={mediaUrl}
        accountName={account?.accountName || 'Your Account'}
        accountHandle={account?.accountId || 'youraccount'}
      />
    );
  };

  if (loading) {
    return (
      <>
        <div className="flex justify-center py-16">
          <Loading />
        </div>
      </>
    );
  }

  const selectedPlatforms = socialAccounts
    .filter(acc => selectedAccounts.includes(acc.id))
    .map(acc => acc.platform);
  const uniquePlatforms = [...new Set(selectedPlatforms)];

  // Accounts whose platform can publish the current (media-derived) content type.
  const effectiveContentType = contentTypeFor(mediaType);
  const supportedAccounts = socialAccounts.filter(a =>
    getSupportedPlatforms(effectiveContentType).includes(a.platform),
  );

  const PANEL = 'rounded-xl border border-border bg-surface p-6';

  return (
    <>
      <div className="w-full">
        <div className="mb-6">
          <Button
            className="mb-4"
            icon={<ArrowBackIcon fontSize="small" />}
            onClick={() => router.push(`/clients/${params.clientId}`)}
          >
            Back to Client
          </Button>

          <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Create Post</h1>
          <p className="text-text-muted">
            Create and publish content to multiple social media accounts
          </p>
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          <div className="flex flex-col gap-6 lg:col-span-2">
            <div className={PANEL}>
              <h2 className="mb-4 text-lg font-semibold text-text">Post Content</h2>

              <Textarea
                rows={6}
                fieldClassName="mb-4"
                placeholder="What's on your mind?"
                value={content}
                onChange={(e) => setContent(e.target.value)}
                hint={`${content.length} characters`}
              />

              <div className="mb-6">
                <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-text">
                  <TagIcon fontSize="small" />
                  Hashtags
                </p>
                {canUseHashtags && hashtagSets.length > 0 && (
                  <div className="mb-2">
                    <p className="text-xs text-text-muted">Saved hashtags</p>
                    <HashtagSetChips
                      sets={hashtagSets}
                      activeTags={hashtags}
                      onApply={applyHashtagSet}
                      onRemove={(remove) => setHashtags(hashtags.filter((tag) => !remove.includes(bare(tag))))}
                      canEdit={can('hashtags', 'update')}
                      canDelete={can('hashtags', 'delete')}
                      onChanged={loadHashtagSets}
                    />
                  </div>
                )}
                {canUseHashtags && (
                  <HashtagSetSaver
                    tags={hashtags}
                    sets={hashtagSets}
                    clientId={params.clientId as string}
                    canCreate={can('hashtags', 'write')}
                    onSaved={loadHashtagSets}
                  />
                )}
                {hashtags.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {hashtags.map((tag) => (
                      <span key={tag} className="inline-flex items-center gap-1">
                        <Badge tone="info">{tag}</Badge>
                        <IconButton
                          label={`Remove ${tag}`}
                          className="h-5 w-5"
                          onClick={() => handleRemoveHashtag(tag)}
                        >
                          <CloseIcon style={{ fontSize: 14 }} />
                        </IconButton>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="mb-4">
                <p className="mb-2 text-sm font-semibold text-text">Media</p>

                <label
                  className={`flex w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-border bg-surface px-3.5 py-2 text-sm font-medium text-text transition-colors hover:bg-surface-muted ${
                    uploading ? 'pointer-events-none opacity-50' : ''
                  }`}
                >
                  <CloudUploadIcon fontSize="small" />
                  {uploading ? 'Uploading...' : 'Upload Image or Video'}
                  <input type="file" hidden accept="image/*,video/*" onChange={handleFileUpload} />
                </label>

                <label
                  className={`mt-2 inline-flex cursor-pointer items-center text-[13px] text-brand hover:underline ${
                    uploading ? 'pointer-events-none opacity-50' : ''
                  }`}
                >
                  Or join several clips into one video
                  <input
                    type="file"
                    hidden
                    multiple
                    accept="video/*"
                    onChange={(event) => {
                      const chosen = Array.from(event.target.files || []);
                      // Two is the fewest there is anything to join.
                      if (chosen.length >= 2) setTimelineFiles(chosen);
                      else if (chosen.length === 1) {
                        toast.warning('Choose two or more clips to join them into one video.');
                      }
                      event.target.value = '';
                    }}
                  />
                </label>
                <p className="text-xs text-text-muted">
                  Trim each clip, set the order, and choose how one becomes the next. Every
                  platform here takes one video per post.
                </p>
              </div>

              {mediaUrl && (
                <div className="relative mt-4">
                  {mediaType === 'video' ? (
                    <video
                      src={mediaUrl}
                      controls
                      className="max-h-[400px] w-full rounded-lg border border-border"
                    />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={mediaUrl}
                      alt=""
                      className="max-h-[400px] w-full rounded-lg border border-border object-contain"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                    />
                  )}
                  <IconButton
                    label="Remove media"
                    className="absolute right-2 top-2 bg-surface hover:bg-danger hover:text-white"
                    onClick={handleRemoveMedia}
                  >
                    <CloseIcon fontSize="small" />
                  </IconButton>

                  <Button
                    size="sm"
                    className="absolute left-2 top-2"
                    disabled={uploading}
                    onClick={async () => {
                      const file = await fileForEditing();
                      if (!file) {
                        toast.error('That file could not be opened for editing. Try re-uploading it.');
                        return;
                      }
                      setMediaFile(file);
                      setEditing(true);
                    }}
                  >
                    Edit
                  </Button>
                  <span className="absolute bottom-2 left-2">
                    <Badge>
                      {mediaType === 'video' ? (
                        <VideoFileIcon style={{ fontSize: 13 }} />
                      ) : (
                        <ImageIcon style={{ fontSize: 13 }} />
                      )}
                      {mediaType === 'video' ? 'Video' : 'Image'}
                    </Badge>
                  </span>
                </div>
              )}
            </div>

            {/* Per-platform wording, folded away until somebody wants it. */}
            <details className="overflow-hidden rounded-xl border border-border bg-surface">
              <summary className="flex cursor-pointer list-none items-center gap-2 p-4 text-text">
                <SettingsIcon fontSize="small" />
                Customize Content Per Platform
              </summary>
              <div className="border-t border-border p-4">
                <Checkbox
                  className="mb-4"
                  checked={customizePerPlatform}
                  onChange={setCustomizePerPlatform}
                  label="Enable platform-specific content"
                />

                {customizePerPlatform && uniquePlatforms.length > 0 && (
                  <div className="flex flex-col gap-4">
                    {uniquePlatforms.map((platform) => {
                      const Icon = platformIcons[platform as keyof typeof platformIcons];
                      const color = platformColors[platform as keyof typeof platformColors];

                      return (
                        <div key={platform}>
                          <div className="mb-2 flex items-center gap-2">
                            <span
                              className="grid size-6 place-items-center rounded-full text-white"
                              // The platform's own colour, which is data.
                              style={{ background: color }}
                            >
                              <Icon style={{ fontSize: 16 }} />
                            </span>
                            <span className="text-sm font-semibold capitalize text-text">
                              {platform}
                            </span>
                          </div>
                          <Textarea
                            rows={3}
                            placeholder={`Custom content for ${platform}...`}
                            value={platformSpecificContent[platform] || ''}
                            onChange={(e) =>
                              handlePlatformContentChange(platform, e.target.value)
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </details>

            <div className={PANEL}>
              <div className="mb-4 flex items-center justify-between gap-4">
                <h2 className="text-lg font-semibold text-text">Select Accounts</h2>
                <Button
                  size="sm"
                  onClick={handleSelectAll}
                  disabled={supportedAccounts.length === 0}
                >
                  {supportedAccounts.length > 0 &&
                  selectedAccounts.length === supportedAccounts.length
                    ? 'Deselect All'
                    : 'Select All'}
                </Button>
              </div>

              {socialAccounts.length === 0 ? (
                <Alert tone="warning">
                  No social accounts connected. Please connect social accounts first.
                </Alert>
              ) : supportedAccounts.length === 0 ? (
                <Alert tone="info">
                  None of your connected accounts support {effectiveContentType} posts. Change
                  or remove the media to see more.
                </Alert>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  {supportedAccounts.map((account) => {
                    const Icon = platformIcons[account.platform as keyof typeof platformIcons];
                    const color = platformColors[account.platform as keyof typeof platformColors];
                    const isSelected = selectedAccounts.includes(account.id);

                    return (
                      <button
                        key={account.id}
                        type="button"
                        onClick={() => handleAccountToggle(account.id)}
                        className={`flex items-center gap-4 rounded-xl border-2 p-4 text-left transition-colors ${
                          isSelected ? 'border-brand' : 'border-border hover:border-brand/50'
                        }`}
                      >
                        <Checkbox
                          checked={isSelected}
                          onChange={() => handleAccountToggle(account.id)}
                        />
                        <span
                          className="grid size-10 shrink-0 place-items-center rounded-full text-white"
                          style={{ background: color }}
                        >
                          <Icon fontSize="small" />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-text">
                            {account.accountName}
                          </span>
                          <span className="block truncate text-xs text-text-muted">
                            @{account.accountId}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className={`${PANEL} sticky top-5 self-start`}>
            <h2 className="mb-4 text-lg font-semibold text-text">Preview</h2>

            {uniquePlatforms.length === 0 ? (
              <Alert tone="info">Select accounts to preview how your post will look</Alert>
            ) : (
              <div>{uniquePlatforms.map((platform) => renderPreview(platform))}</div>
            )}

            <hr className="my-6 border-border" />

            <div className="flex flex-col gap-4">
              <Button
                fullWidth
                variant="primary"
                size="lg"
                icon={<SendIcon fontSize="small" />}
                loading={posting}
                onClick={handlePost}
                disabled={!content.trim() || selectedAccounts.length === 0}
              >
                {posting ? 'Posting...' : 'Post Now'}
              </Button>

              <Button
                fullWidth
                size="lg"
                icon={<ScheduleIcon fontSize="small" />}
                onClick={handleOpenScheduleDialog}
                disabled={!content.trim() || selectedAccounts.length === 0}
              >
                Schedule Post
              </Button>
            </div>

            {selectedAccounts.length > 0 && (
              <div className="mt-6">
                <p className="text-sm text-text-muted">
                  Posting to {selectedAccounts.length} account
                  {selectedAccounts.length > 1 ? 's' : ''}:
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {socialAccounts
                    .filter((acc) => selectedAccounts.includes(acc.id))
                    .map((account) => {
                      const Icon = platformIcons[account.platform as keyof typeof platformIcons];

                      return (
                        <span key={account.id} className="inline-flex items-center gap-1">
                          <Badge>
                            <Icon style={{ fontSize: 13 }} />
                            {account.accountName}
                          </Badge>
                          <IconButton
                            label={`Remove ${account.accountName}`}
                            className="h-5 w-5"
                            onClick={() => handleAccountToggle(account.id)}
                          >
                            <CloseIcon style={{ fontSize: 14 }} />
                          </IconButton>
                        </span>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        </div>

        <MediaEditorDialog
          open={editing}
          file={mediaFile}
          onCancel={() => setEditing(false)}
          onSave={(edited) => {
            setEditing(false);
            acceptEditedMedia(edited);
          }}
        />

        <TimelineDialog
          open={timelineFiles.length >= 2}
          files={timelineFiles}
          onCancel={() => setTimelineFiles([])}
          onDone={(joined) => {
            setTimelineFiles([]);
            acceptEditedMedia(joined);
          }}
        />

        <Modal
          open={showScheduleDialog}
          onClose={() => setShowScheduleDialog(false)}
          size="md"
          title="Schedule Post"
          footer={
            <>
              <Button onClick={() => setShowScheduleDialog(false)} disabled={scheduling}>
                Cancel
              </Button>
              <Button
                variant="primary"
                icon={<ScheduleIcon fontSize="small" />}
                onClick={handleSchedulePost}
                loading={scheduling}
                disabled={!scheduleDate || !scheduleTime}
              >
                Schedule Post
              </Button>
            </>
          }
        >
          <Alert tone="info" className="mb-6">
            Your post will be automatically published at the scheduled time to all selected
            accounts.
            {customizePerPlatform && (
              <span className="mt-1 block text-xs">
                Note: Platform-specific content customization is currently only available for
                immediate posting.
              </span>
            )}
          </Alert>

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              type="date"
              label="Date"
              value={scheduleDate}
              onChange={(e) => setScheduleDate(e.target.value)}
              min={new Date().toISOString().split('T')[0]}
            />
            <Input
              type="time"
              label="Time"
              value={scheduleTime}
              onChange={(e) => setScheduleTime(e.target.value)}
            />
          </div>

          <div className="mt-6 rounded-lg bg-surface-muted p-4">
            <p className="text-sm font-semibold text-text">Summary:</p>
            <p className="text-sm text-text">
              • Posting to {selectedAccounts.length} account
              {selectedAccounts.length > 1 ? 's' : ''}
            </p>
            {mediaUrl && (
              <p className="text-sm text-text">
                • Includes {mediaType === 'video' ? 'video' : 'image'}
              </p>
            )}
            {hashtags.length > 0 && (
              <p className="text-sm text-text">
                • {hashtags.length} hashtag{hashtags.length > 1 ? 's' : ''}
              </p>
            )}
          </div>

          {scheduleDate && scheduleTime && (
            <Alert tone="success" className="mt-4">
              Post will be published on{' '}
              {new Date(`${scheduleDate}T${scheduleTime}`).toLocaleString()}
            </Alert>
          )}
        </Modal>
      </div>
    </>
  );
}

'use client';

import { usePermissions } from '@/hooks/usePermissions';
import React, { useState, useEffect } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  IconButton,
  Input,
  Modal,
  Select,
  Textarea,
  Tooltip,
  cn,
} from '@/components/ui';
import {
  CloudUpload as CloudUploadIcon,
  PhotoLibrary as PhotoLibraryIcon,
  Send as SendIcon,
  Tune as TuneIcon,
  PlayCircleFilled as PlayIcon,
  Schedule as ScheduleIcon,
  CheckCircle as CheckCircleIcon,
  ErrorOutline as ErrorOutlineIcon,
  Close as CloseIcon,
  LockOutlined as LockIcon,
  Edit as EditIcon,
  Add as AddIcon,
  ArrowBack as ArrowBackIcon,
  AutoAwesome as SparkleIcon,
  Tag as TagIcon,
  AlternateEmail as MentionIcon,
  Link as LinkIcon,
  ChatBubbleOutline as FirstCommentIcon,
  Title as TitleIcon,
  AddPhotoAlternateOutlined as AddMediaIcon,
  EmojiEmotionsOutlined as EmojiIcon,
  TextFields as TextFieldsIcon,
  Image as ImageIcon,
  Videocam as VideocamIcon,
  ViewCarousel as CarouselIcon,
  AutoStories as StoryIcon,
  Movie as ReelIcon,
} from '@/components/icons';
import { format } from 'date-fns';
import { useRouter, useSearchParams } from 'next/navigation';
import api from '@/services/api';
import { usePlanLimits } from '@/hooks/usePlanLimits';
import { useConfirm } from '@/hooks/useConfirm';
import { useCanPublish } from '@/hooks/useCanPublish';
import { useNeedsApproval } from '@/hooks/useNeedsApproval';
import { usePublishNotifications } from '@/contexts/PublishNotificationsContext';
import {
  INITIAL_TIKTOK_FORM_STATE,
  TikTokCreatorInfo,
  TikTokFormState,
  TikTokPostSettings,
  toTikTokOptionsPayload,
  validateTikTokSettings,
} from '@/components/post/TikTokPostSettings';
import { PinterestBoardSelector } from '@/components/post/PinterestBoardSelector';
import { DiscordChannelSelector } from '@/components/post/DiscordChannelSelector';
import { describeContentCuts, moveItem } from '@/lib/platformFit';
import { ContentCutsDialog } from '@/components/posts/ContentCutsDialog';
import { useContentCutsGate } from '@/components/posts/useContentCutsGate';
import { MediaOrderControls, useMediaReorder } from '@/components/media/MediaReorder';
import { SocialSetsBar } from '@/components/posts/SocialSetsBar';
import { THREAD_PLATFORMS, ThreadComposer } from '@/components/posts/ThreadComposer';
import { BuyAiCreditsModal, type AiCreditBalance } from '@/components/ai/BuyAiCreditsModal';
import { TrainAccountAiModal, type AccountAiTarget } from '@/components/ai/TrainAccountAiModal';
import { AiHistoryPanel, type AiHistoryEntry, type AiHistoryPart } from '@/components/ai/AiHistoryPanel';
import { History as HistoryIcon } from '@/components/icons';
import { extractMediaFramesForAi } from '@/utils/mediaFrames';
import toast from '@/utils/toast';
import { ContentType, PostStatus, ScheduleFrequency } from '@/types/post';
import StockMediaPicker, { type PickedUploadedVideo } from '@/components/media/StockMediaPicker';
import { PLATFORM_SUPPORT } from '@/config/platformSupport';
import dynamic from 'next/dynamic';

// Client-only: the editor touches canvas, and its video path pulls in wasm.
const MediaEditorDialog = dynamic(() => import('@/components/media/MediaEditorDialog'), {
  ssr: false,
});
const TimelineDialog = dynamic(() => import('@/components/media/TimelineDialog'), {
  ssr: false,
});
import {
  PlatformIcon,
  getPlatform,
  getPlatformColor,
  getPlatformName,
  type PlatformDefinition,
} from '@/config/platforms';
import { SocialMediaPreview } from '@/components/post/SocialMediaPreviews';
import { Category, CategoryFormDialog, TimeSlot } from '@/components/categories/CategoryFormDialog';
import HashtagSetChips from '@/components/post/HashtagSetChips';
import HashtagSetSaver from '@/components/post/HashtagSetSaver';
import { pasteTags } from '@/utils/pasteTags';
import {
  allTimezones,
  detectedTimezone,
  toZonedInput,
  wallTimeInZoneToUtc,
} from '@/utils/timezone';

const SLOT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Tue 09:00, Thu 13:00" — or nothing, so the option label stays on one line. */
function categorySlotsSummary(slots?: TimeSlot[]): string {
  if (!slots?.length) return '';
  return slots
    .slice()
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.timeOfDay.localeCompare(b.timeOfDay))
    .map((slot) => `${SLOT_DAYS[slot.dayOfWeek]} ${slot.timeOfDay}`)
    .join(', ');
}

/**
 * Instagram feed photos must be between 4:5 (tall) and 1.91:1 (wide); the publishing
 * API rejects anything else. A photo outside that is centre-cropped to the nearest
 * edge of the range on the way in, so the default is a post that publishes. Edit
 * image can still re-crop it. GIFs are left alone: a canvas would flatten them.
 */
async function fitToInstagram(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') return file;

  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = url;
    });

    const { naturalWidth: w, naturalHeight: h } = image;
    const ratio = w / h;
    const target = ratio < 0.8 ? 0.8 : ratio > 1.91 ? 1.91 : null;
    if (!target || !w || !h) return file;

    // Keep the full width of a tall photo (or full height of a wide one).
    const cropW = target < ratio ? Math.round(h * target) : w;
    const cropH = target < ratio ? h : Math.round(w / target);
    const canvas = document.createElement('canvas');
    canvas.width = cropW;
    canvas.height = cropH;
    canvas
      .getContext('2d')!
      .drawImage(image, (w - cropW) / 2, (h - cropH) / 2, cropW, cropH, 0, 0, cropW, cropH);

    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92));
    return blob ? new File([blob], file.name, { type }) : file;
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const EMOJI_GROUPS: { label: string; emojis: string[] }[] = [
  { label: 'Smileys', emojis: ['😀', '😂', '🥰', '😍', '😎', '🤩', '😉', '😊', '🤔', '😅', '🙌', '👏', '🙏', '💪', '👍', '👀'] },
  { label: 'Hearts & symbols', emojis: ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '✨', '🔥', '⭐', '💯', '✅', '❌', '⚡', '💥'] },
  { label: 'Business', emojis: ['🚀', '📈', '📊', '💡', '🎯', '💼', '💰', '🛒', '📣', '📢', '📌', '📅', '⏰', '🏆', '🎁', '🔗'] },
  { label: 'Life & nature', emojis: ['🎉', '🎊', '☕', '🍕', '🌍', '🌸', '🌞', '🌈', '🌙', '📸', '🎵', '✈️', '🏖️', '🏠', '🐶', '🌱'] },
  { label: 'Arrows', emojis: ['👉', '👇', '👆', '➡️', '⬇️', '🔽', '▶️', '🔝'] },
];

export default function CreatePostPage() {
  const { hasPermission, can } = usePermissions();
  // Same rule the Sources page and the server apply: creating a set needs write.
  const canCreateSet = can('hashtags', 'write');
  // Upgrade prompts only for someone who can act on billing.
  const canSeeBilling = hasPermission('billing', 'read') || hasPermission('billing', 'manage');
  const searchParams = useSearchParams();
  const router = useRouter();
  const confirm = useConfirm();
  const { trackBackgroundPublish } = usePublishNotifications();
  // Under review: drafting only. Schedule and Publish are not offered until approval.
  const canPublishPosts = useCanPublish();
  // Approvals on, and this person cannot publish alone: they submit for approval instead of
  // publishing, rather than publishing and being refused.
  const needsApproval = useNeedsApproval();
  const [loading, setLoading] = useState(false);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [activeOptionModal, setActiveOptionModal] = useState<
    null | 'hashtags' | 'mentions' | 'link' | 'firstComment' | 'title' | 'ai' | 'media' | 'emoji'
  >(null);
  // Last caret position in the caption, so emoji go where the user was typing.
  const captionCaret = React.useRef<number | null>(null);
  const [activePreviewId, setActivePreviewId] = useState<string | null>(null);
  const [draggingMedia, setDraggingMedia] = useState(false);
  const [aiCredits, setAiCredits] = useState<AiCreditBalance | null>(null);
  const [buyAiCreditsOpen, setBuyAiCreditsOpen] = useState(false);
  const [trainingAccount, setTrainingAccount] = useState<AccountAiTarget | null>(null);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiCaptionType, setAiCaptionType] = useState<
    'auto' | 'storytelling' | 'promotional' | 'educational' | 'funny' | 'engagement' | 'announcement' | 'minimal'
  >('auto');
  const [aiTailorPerAccount, setAiTailorPerAccount] = useState(true);
  const [aiGeneratingMode, setAiGeneratingMode] = useState<string | null>(null);
  const [previousAiSnapshot, setPreviousAiSnapshot] = useState<{
    content: string;
    hashtags: string;
    title: string;
    firstComment: string;
    mentions: string;
    platformContent: Record<string, string>;
  } | null>(null);
  const aiGenerating = aiGeneratingMode !== null;
  const [aiHistoryOpen, setAiHistoryOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  // Social accounts
  const [socialAccounts, setSocialAccounts] = useState<any[]>([]);
  const [clients, setClients] = useState<any[]>([]);
  // Jobs this person was hired for in the workspace; a post can be tagged with one.
  const [openEngagements, setOpenEngagements] = useState<{ id: string; title: string | null }[]>([]);
  const [engagementId, setEngagementId] = useState('');
  // Asked after a post tagged with a job goes out; the creator decides, nothing is automatic.
  const [deliverPrompt, setDeliverPrompt] = useState<{ id: string; title: string; next: string } | null>(null);
  // Set once the job was marked from the results dialog after a partly published post.
  const [markedFromResults, setMarkedFromResults] = useState(false);
  const [delivering, setDelivering] = useState(false);
  // Planned slots with no post against them yet — the whole point of planning ahead is
  // being able to fill one in from here.
  const [contentPlans, setContentPlans] = useState<any[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState('');

  // Form data
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [clientId, setClientId] = useState('');
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([]);
  // "Feed and story": Facebook and Instagram publish the two surfaces separately,
  // so choosing both is a second publish rather than a different content type.
  const [shareToStory, setShareToStory] = useState(false);
  const [tiktokCreatorInfo, setTikTokCreatorInfo] = useState<TikTokCreatorInfo | null>(null);
  const [tiktokCreatorLoading, setTikTokCreatorLoading] = useState(false);
  const [tiktokForm, setTikTokForm] = useState<TikTokFormState>(INITIAL_TIKTOK_FORM_STATE);
  const [pinterestBoardId, setPinterestBoardId] = useState('');
  const [discordChannelId, setDiscordChannelId] = useState('');
  const [contentType, setContentType] = useState<ContentType>(ContentType.IMAGE);
  // Files chosen but not yet uploaded (or reused uploaded videos carrying `existingUrl`).
  // New files don't reach the server until the post is confirmed, and reused library
  // videos pass their stored URL straight through without duplicating storage.
  const [pendingMedia, setPendingMedia] = useState<
    { file: File; previewUrl: string; existingUrl?: string; thumbnailUrl?: string }[]
  >([]);
  const [timelineOpen, setTimelineOpen] = useState(false);
  // Which pending item the editor is open on, by index.
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [loadingEditorIndex, setLoadingEditorIndex] = useState<number | null>(null);
  // Poster frames picked in the video editor, by media index.
  // The cover frame picked in the video editor, by media index, and where in the edited
  // video it sits. Uploaded with the post.
  const [coverFiles, setCoverFiles] = useState<Record<number, { file: File; atSec: number }>>({});
  // Longest pending video, in seconds. Needed to warn before an over-length
  // upload is rejected by the platform after the whole file has gone up.
  const [videoSeconds, setVideoSeconds] = useState(0);
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [stockOpen, setStockOpen] = useState(false);
  const [hashtags, setHashtags] = useState('');
  const { limits: planLimits, accountType, isActual: planKnown } = usePlanLimits();
  // Absent means included, so only an explicit false closes the feature.
  // Open until the real plan has arrived: before that the limits are a guess (Free, which has
  // no hashtags), and showing "not part of your plan" for a moment, or for good if the plan
  // request failed, is wrong for anyone who has them. The server still enforces the plan.
  const canUseHashtags = !planKnown || planLimits.hasHashtags !== false;
  const [mentions, setMentions] = useState('');
  // Accounts mentioned in earlier posts: saved with each post, offered again here.
  const [recentMentions, setRecentMentions] = useState<{ mention: string; uses: number }[]>([]);
  useEffect(() => {
    api
      .getRecentMentions()
      .then((response) => setRecentMentions(response.data?.data ?? response.data ?? []))
      .catch(() => undefined); // suggestions are a convenience; the field works without them
  }, []);
  const [linkUrl, setLinkUrl] = useState('');
  const [firstComment, setFirstComment] = useState('');
  // Follow-up posts published as replies on X, Bluesky, Threads and Mastodon.
  const [threadEnabled, setThreadEnabled] = useState(false);
  const [threadParts, setThreadParts] = useState<string[]>([]);
  const [categoryId, setCategoryId] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [categories, setCategories] = useState<(Category & { isOverPlanLimit?: boolean })[]>([]);
  // Editing or creating a category inline, without leaving the composer to do it.
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [hashtagSets, setHashtagSets] = useState<{ id: string; name: string; hashtags: string[]; isOverPlanLimit?: boolean }[]>([]);
  // Caption overrides keyed by social account id. An account with no entry publishes the
  // shared content, which is also what the server assumes.
  const [platformContent, setPlatformContent] = useState<Record<string, string>>({});
  const [customizingAccountId, setCustomizingAccountId] = useState<string | null>(null);

  // Publishing straight away
  const [showPublishDialog, setShowPublishDialog] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishResult, setPublishResult] = useState<{
    success: number;
    failed: number;
    results: Array<{ platform: string; success: boolean; url?: string; error?: string }>;
  } | null>(null);

  // Scheduling
  const [showScheduleDialog, setShowScheduleDialog] = useState(false);
  const [scheduledFor, setScheduledFor] = useState<Date | null>(null);

  /**
   * Arriving from a calendar slot: the composer opens on that time and category
   * rather than making somebody re-enter what they just clicked.
   */
  useEffect(() => {
    const when = searchParams?.get('at');
    const category = searchParams?.get('categoryId');

    if (when) {
      const parsed = new Date(when);
      if (!Number.isNaN(parsed.getTime())) setScheduledFor(parsed);
    }
    // Category queue is switched off in the form, so a link carrying one is ignored.
    // if (category) setCategoryId(category);

    // Arriving from the video editor's "Use in a post": attach the rendered file.
    const mediaUrl = searchParams?.get('mediaUrl');
    if (mediaUrl && /^https?:\/\//.test(mediaUrl)) {
      setMediaUrls((current) => (current.includes(mediaUrl) ? current : [...current, mediaUrl]));
    }
  }, [searchParams]);
  const [frequency, setFrequency] = useState<ScheduleFrequency>(ScheduleFrequency.ONCE);
  // The zone the typed clock time is read in — changing it reinterprets the
  // same on-screen "2:00 PM" as a different UTC instant, it doesn't just relabel it.
  const [timezone, setTimezone] = useState(detectedTimezone());
  // Starts in the organization's own zone (company, agency or creator account alike), so
  // a time typed here means what the person expects without picking a zone first.
  useEffect(() => {
    api
      .getOrganization()
      .then((response) => {
        const zone = response.data?.data?.timezone ?? response.data?.timezone;
        if (zone) setTimezone(zone);
      })
      .catch(() => undefined); // keeps the device's zone
  }, []);
  const TIMEZONE_OPTIONS = React.useMemo(() => allTimezones(timezone), [timezone]);

  // Waits for the account type, which decides whether the client list is worth
  // asking for. It arrives from the cached organization, so this is not an extra
  // round trip.
  useEffect(() => {
    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountType]);

  /**
   * Add a saved set to the hashtag field, skipping any tag already there — the
   * point of the sets is that a tag reads the same way every time, and pasting one
   * in twice defeats that.
   */
  /**
   * Choosing a category brings its hashtags with it.
   *
   * The same merge as picking a set by hand, so nothing already typed is lost and no tag
   * arrives twice — and it is only a starting point: they land in the field, editable,
   * rather than being attached invisibly at publish time.
   */
  const handleCategorySaved = async (saved: Category) => {
    const response = await api.getContentCategories().catch(() => ({ data: categories }));
    const freshCategories: (Category & { isOverPlanLimit?: boolean })[] = response.data || [];
    setCategories(freshCategories);
    setCategoryId(saved.id);
    const hashtagSet = freshCategories.find((category) => category.id === saved.id)?.hashtagCollection;
    if (hashtagSet?.hashtags?.length) applyHashtagSet(hashtagSet);
  };

  const applyCategoryHashtags = (nextCategoryId: string) => {
    const set = categories.find((category) => category.id === nextCategoryId)
      ?.hashtagCollection;

    if (set?.hashtags?.length) applyHashtagSet(set);
  };

  // Hashtags already saved in sets or used in earlier posts, offered as one-tap chips.
  const [knownHashtags, setKnownHashtags] = useState<
    { tag: string; source: 'saved' | 'post'; count?: number }[]
  >([]);
  const knownHashtagsLoaded = React.useRef(false);

  useEffect(() => {
    if (activeOptionModal !== 'hashtags' || knownHashtagsLoaded.current) return;
    knownHashtagsLoaded.current = true;
    api
      .searchHashtags('')
      .then((res) => {
        const results: { tag: string; source: string; count?: number }[] = res.data?.results || [];
        setKnownHashtags(
          results.filter(
            (r): r is { tag: string; source: 'saved' | 'post'; count?: number } =>
              r.source === 'saved' || r.source === 'post',
          ),
        );
      })
      .catch(() => {
        knownHashtagsLoaded.current = false;
      });
  }, [activeOptionModal]);

  const toggleHashtag = (tag: string) => {
    const current = asList(hashtags).map((t) => t.replace(/^#+/, ''));
    const has = current.some((t) => t.toLowerCase() === tag.toLowerCase());
    setHashtags(
      (has ? current.filter((t) => t.toLowerCase() !== tag.toLowerCase()) : [...current, tag]).join(
        ', ',
      ),
    );
  };

  const reloadHashtagSets = async () => {
    const res = await api.getHashtagSets().catch(() => null);
    if (res) setHashtagSets(res.data || []);
  };

  const applyHashtagSet = async (set: { id: string; hashtags: string[] }) => {
    const existing = hashtags
      .split(',')
      .map((tag) => tag.trim().replace(/^#/, '').toLowerCase())
      .filter(Boolean);

    const merged = [...existing];
    for (const tag of set.hashtags) {
      if (!merged.includes(tag)) merged.push(tag);
    }

    setHashtags(merged.join(', '));

    // Counted so the most useful sets rise to the top of the list.
    api.useHashtagSet(set.id).catch(() => undefined);
  };

  const fetchData = async () => {
    setAccountsLoading(true);
    try {
      // The client picker only appears on agency accounts, so a company or
      // creator workspace has nothing to show and nothing to ask for.
      const wantsClients = accountType === 'agency';

      // Each optional resource catches independently so a restricted/unavailable
      // feature (e.g. content plans on a lower tier) never blocks loading accounts.
      const [accountsRes, clientsRes, plansRes, categoriesRes, hashtagSetsRes, engagementsRes, aiCreditsRes] = await Promise.all([
        api.getSocialAccounts().catch(() => ({ data: [] })),
        wantsClients ? api.getClients().catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
        api.getContentPlans({ isFulfilled: false }).catch(() => ({ data: [] })),
        api.getContentCategories().catch(() => ({ data: [] })),
        api.getHashtagSets().catch(() => ({ data: [] })),
        api.getOpenEngagementsForPost().catch(() => ({ data: [] })),
        api.getAiCredits().catch(() => ({ data: null })),
      ]);
      const jobs = engagementsRes.data || [];
      setOpenEngagements(jobs);
      // One job to tag is the common case, so it is already chosen.
      if (jobs.length === 1) setEngagementId(jobs[0].id);
      setCategories(categoriesRes.data || []);
      setHashtagSets(hashtagSetsRes.data || []);
      setSocialAccounts(Array.isArray(accountsRes.data) ? accountsRes.data : []);
      setClients(Array.isArray(clientsRes.data) ? clientsRes.data : []);
      const creditsData = aiCreditsRes.data?.data ?? aiCreditsRes.data ?? null;
      if (creditsData) setAiCredits(creditsData);

      // Only slots still ahead of us; a plan whose date has passed is history.
      const now = new Date();
      setContentPlans(
        (plansRes.data || [])
          .filter((plan: any) => new Date(plan.plannedDate) >= now)
          .sort(
            (a: any, b: any) =>
              new Date(a.plannedDate).getTime() - new Date(b.plannedDate).getTime(),
          ),
      );
    } catch (err) {
      console.error('Error fetching data:', err);
    } finally {
      setAccountsLoading(false);
    }
  };

  /**
   * Adopt a planned slot: take its time, its client, and preselect the accounts on the
   * channels it names. The post is linked to the plan on save, which marks it fulfilled.
   */
  const handleSelectPlan = (planId: string) => {
    setSelectedPlanId(planId);
    if (!planId) return;

    const plan = contentPlans.find((p) => p.id === planId);
    if (!plan) return;

    if (plan.title && !title) setTitle(plan.title);
    if (plan.description && !content) setContent(plan.description);
    if (plan.clientId) setClientId(plan.clientId);
    setScheduledFor(new Date(plan.plannedDate));

    // Accounts on the planned channels that also support the chosen content type.
    // A plain-text post cannot go to Instagram, TikTok, Pinterest or YouTube, so a plan
    // naming one of them starts as an image post rather than dropping those channels.
    const planned: string[] = plan.platforms || [];
    let type = contentType;
    if (
      type === ContentType.TEXT &&
      planned.some((platform) => !PLATFORM_SUPPORT[ContentType.TEXT].includes(platform as any))
    ) {
      type = ContentType.IMAGE;
      setContentType(type);
    }
    if (planned.length > 0) {
      const allowed = PLATFORM_SUPPORT[type] || [];
      setSelectedAccounts(
        socialAccounts
          .filter((a) => planned.includes(a.platform) && allowed.includes(a.platform))
          .map((a) => a.id),
      );
    }
  };

  // "Create the post" on a calendar plan lands here with ?planId=, so the plan is
  // picked as soon as plans and accounts have loaded.
  const planIdParam = searchParams?.get('planId');
  useEffect(() => {
    if (
      planIdParam &&
      !selectedPlanId &&
      socialAccounts.length > 0 &&
      contentPlans.some((plan) => plan.id === planIdParam)
    ) {
      handleSelectPlan(planIdParam);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planIdParam, contentPlans, socialAccounts]);

  /** Link the new post to the plan it fills, if one was chosen. */
  const fulfilSelectedPlan = async (postId: string) => {
    if (!selectedPlanId || !postId) return;
    try {
      await api.fulfillContentPlan(selectedPlanId, postId);
    } catch (err) {
      // The post exists either way; failing to tick the plan off should not look like a
      // failed publish.
      console.warn('Could not mark the content plan as fulfilled:', err);
    }
  };

  const handleAccountChange = (next: string[]) => {
    setSelectedAccounts(next);

    // An override for an account that is no longer selected would be sent on save and
    // silently reattach that channel's old copy if it were reselected.
    setPlatformContent((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([id]) => next.includes(id))),
    );
    setCustomizingAccountId((current) => (current && next.includes(current) ? current : null));
  };

  // What media each content type expects.
  const getMediaSpec = (ct: ContentType) => {
    switch (ct) {
      case ContentType.IMAGE:
        return { accept: 'image/*', multiple: false, label: 'Image', min: 1 };
      case ContentType.CAROUSEL:
        return { accept: 'image/*', multiple: true, label: 'Images (2 or more)', min: 2 };
      case ContentType.VIDEO:
        return { accept: 'video/*', multiple: false, label: 'Video', min: 1 };
      case ContentType.REEL:
        return { accept: 'video/*', multiple: false, label: 'Reel video', min: 1 };
      case ContentType.STORY:
        return { accept: 'image/*,video/*', multiple: false, label: 'Image or video', min: 1 };
      default:
        return null; // TEXT — no media
    }
  };

  const mediaSpec = getMediaSpec(contentType);

  // Only the connected accounts whose platform supports the chosen content type.
  const supportedPlatforms = PLATFORM_SUPPORT[contentType] || [];
  const supportedAccounts = socialAccounts.filter((a) => supportedPlatforms.includes(a.platform));

  const isVideoUrl = (url: string) => /\.(mp4|mov|webm|avi|m4v)(\?|$)/i.test(url);

  const asList = (value: string) =>
    value.split(',').map((item) => item.trim()).filter(Boolean);

  /**
   * The caption as the platforms will actually receive it.
   *
   * The server appends hashtags and mentions that were not already typed inline
   * (post-publisher's appendTags), so the counter and previews have to do the same or
   * they would under-report the length that gets published.
   */
  const composedContent = React.useMemo(() => {
    const tags = [
      ...asList(hashtags).map((tag) => `#${tag.replace(/^[#@]+/, '')}`),
      ...asList(mentions).map((tag) => `@${tag.replace(/^[#@]+/, '')}`),
    ].filter((tag) => tag.length > 1);

    const missing = [...new Set(tags)].filter((tag) => {
      const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return !new RegExp(`${escaped}(?![\\w])`, 'i').test(content);
    });

    if (missing.length === 0) return content;
    return content ? `${content}\n\n${missing.join(' ')}` : missing.join(' ');
  }, [content, hashtags, mentions]);

  /** The caption for one account: its override if it has one, else the shared content. */
  const contentForAccount = (accountId: string) =>
    platformContent[accountId] ?? content;

  /**
   * Same as composedContent, but for one account's own caption, plus the link where
   * the server puts it in the caption (post-publisher's appendLink).
   */
  const composedForAccount = (accountId: string) => {
    const platform = socialAccounts.find((account) => account.id === accountId)?.platform;
    const url = linkUrl.trim();
    const caption = composedTagsForAccount(accountId);
    if (!url || ['facebook', 'pinterest', 'google_business'].includes(platform) || caption.includes(url)) {
      return caption;
    }
    return caption ? `${caption}\n\n${url}` : url;
  };

  const composedTagsForAccount = (accountId: string) => {
    const base = contentForAccount(accountId);
    if (base === content) return composedContent;

    const tags = [
      ...asList(hashtags).map((tag) => `#${tag.replace(/^[#@]+/, '')}`),
      ...asList(mentions).map((tag) => `@${tag.replace(/^[#@]+/, '')}`),
    ].filter((tag) => tag.length > 1);
    const missing = [...new Set(tags)].filter((tag) => {
      const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return !new RegExp(`${escaped}(?![\\w])`, 'i').test(base);
    });
    if (missing.length === 0) return base;
    return base ? `${base}\n\n${missing.join(' ')}` : missing.join(' ');
  };

  const selectedPlatformMeta = selectedAccounts
    .map((id) => socialAccounts.find((account) => account.id === id))
    .filter(Boolean)
    .map((account: any) => ({ account, meta: getPlatform(account.platform) }))
    .filter((entry) => entry.meta) as Array<{ account: any; meta: PlatformDefinition }>;

  // Stories only exist on Facebook and Instagram, and only for a post that carries
  // media. A post that is already a Story has nothing to duplicate.
  const storyCapableAccounts = selectedPlatformMeta.filter(({ account }) =>
    ['facebook', 'instagram'].includes(account.platform),
  );
  const canAlsoShareToStory =
    contentType !== ContentType.STORY &&
    contentType !== ContentType.TEXT &&
    storyCapableAccounts.length > 0;

  // Every selected platform the caption or media count is already too big for. Adapters
  // silently truncate, so without this the author never learns what was cut.
  const overLimit = selectedPlatformMeta.filter(
    ({ account, meta }) => composedForAccount(account.id).length > meta.maxTextLength,
  );
  const overMediaLimit = selectedPlatformMeta.filter(
    ({ meta }) => pendingMedia.length > meta.maxMediaCount,
  );
  const overDurationLimit = selectedPlatformMeta.filter(
    ({ meta }) => meta.maxVideoSeconds != null && videoSeconds > meta.maxVideoSeconds,
  );

  /**
   * Everything a platform will cut from this post, one line per account. The server
   * trims instead of failing, so this is the author's one chance to see it.
   */
  const contentCuts = describeContentCuts(
    selectedPlatformMeta.map(({ account }) => ({
      platform: account.platform,
      accountName: account.accountName,
      caption: composedForAccount(account.id),
    })),
    pendingMedia.length,
    videoSeconds,
  );
  const { gate: confirmCuts, dialogProps: cutsDialogProps } = useContentCutsGate(contentCuts);

  // Selected accounts that publish a thread as a reply chain, and the rest, which get the first post only.
  const threadAccounts = selectedPlatformMeta
    .filter(({ account }) => (THREAD_PLATFORMS as readonly string[]).includes(account.platform))
    .map(({ account }) => ({ platform: account.platform, accountName: account.accountName }));
  const nonThreadNetworks = Array.from(
    new Set(
      selectedPlatformMeta
        .filter(({ account }) => !(THREAD_PLATFORMS as readonly string[]).includes(account.platform))
        .map(({ meta }) => meta.name),
    ),
  );
  const threadPayload =
    threadEnabled && threadAccounts.length > 0
      ? threadParts.map((part) => part.trim()).filter(Boolean)
      : null;

  // The tightest budget among the selected platforms — the one worth counting against.
  const tightestLimit = selectedPlatformMeta.length
    ? Math.min(...selectedPlatformMeta.map(({ meta }) => meta.maxTextLength))
    : null;

  // Switching content type resets now-incompatible media and deselects accounts
  // whose platform can't publish the new type.
  const handleContentTypeChange = (ct: ContentType) => {
    setContentType(ct);
    setMediaUrls([]);
    // Picked-but-not-yet-uploaded files too: an image chosen for an Image post would
    // otherwise stay on screen, and be uploaded, after switching to Video.
    setPendingMedia((prev) => {
      prev.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      return [];
    });
    const allowed = PLATFORM_SUPPORT[ct] || [];
    setSelectedAccounts((prev) =>
      prev.filter((id) => {
        const acc = socialAccounts.find((a) => a.id === id);
        return acc && allowed.includes(acc.platform);
      }),
    );
  };

  // Measure the pending videos. Metadata-only load, so it costs nothing much.
  useEffect(() => {
    let cancelled = false;
    const videos = pendingMedia.filter((item) => item.file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(item.file.name));

    if (videos.length === 0) {
      setVideoSeconds(0);
      return;
    }

    Promise.all(
      videos.map(
        (item) =>
          new Promise<number>((resolve) => {
            const probe = document.createElement('video');
            probe.preload = 'metadata';
            probe.onloadedmetadata = () => resolve(probe.duration || 0);
            probe.onerror = () => resolve(0);
            probe.src = item.previewUrl;
          }),
      ),
    ).then((durations) => {
      if (!cancelled) setVideoSeconds(Math.max(0, ...durations));
    });

    return () => {
      cancelled = true;
    };
  }, [pendingMedia]);

  // Object URLs live until revoked; drop them when leaving the page.
  useEffect(() => {
    return () => {
      pendingMedia.forEach((item) => {
        if (item.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl);
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Effective agency client: explicit Client selection, or inferred from selected accounts. */
  const effectiveClientId = React.useMemo(() => {
    if (accountType !== 'agency') return undefined;
    if (clientId) return clientId;
    const accountClientIds = Array.from(
      new Set(
        selectedAccounts
          .map((id) => socialAccounts.find((account) => account.id === id)?.clientId)
          .filter(Boolean) as string[],
      ),
    );
    return accountClientIds.length === 1 ? accountClientIds[0] : undefined;
  }, [accountType, clientId, selectedAccounts, socialAccounts]);

  /**
   * A stock image arrives as a URL in our own storage. Fetching it back as a file
   * puts it in the same pending list an upload lands in — same preview, same
   * editor, same validation — rather than creating a second kind of attachment
   * that only some of the tools understand.
   */
  const addStockImage = async (url: string) => {
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      const raw = new File([blob], url.split('/').pop() || 'stock.jpg', { type: blob.type });
      const file = instagramSelected() ? await fitToInstagram(raw) : raw;

      setPendingMedia((current) => [
        ...current,
        { file, previewUrl: URL.createObjectURL(file) },
      ]);
    } catch {
      // Storage that does not allow a cross-origin read still gives us the URL;
      // attach it as an already-stored entry so validation and publishing still work.
      const fallbackName = url.split('/').pop()?.split('?')[0] || 'stock.jpg';
      const placeholder = new File([], fallbackName, { type: 'image/jpeg' });
      setPendingMedia((current) => [
        ...current,
        { file: placeholder, previewUrl: url, existingUrl: url },
      ]);
    }
  };

  /**
   * Reuse a video already uploaded to our storage (company library or agency client library).
   * Attached directly via `existingUrl` so large videos aren't downloaded and re-uploaded.
   */
  const addStockVideo = (video: PickedUploadedVideo) => {
    const filename = video.url.split('/').pop()?.split('?')[0] || 'uploaded-video.mp4';
    const ext = filename.split('.').pop()?.toLowerCase();
    const mime =
      ext === 'mov'
        ? 'video/quicktime'
        : ext === 'webm'
          ? 'video/webm'
          : 'video/mp4';
    const placeholder = new File([], video.title ? `${video.title}.${ext || 'mp4'}` : filename, {
      type: mime,
    });
    const entry = {
      file: placeholder,
      previewUrl: video.url,
      existingUrl: video.url,
      thumbnailUrl: video.thumbnailUrl,
    };

    const acceptsVideo =
      contentType === ContentType.VIDEO ||
      contentType === ContentType.REEL ||
      contentType === ContentType.STORY;

    if (!acceptsVideo) {
      setContentType(ContentType.VIDEO);
      const allowed = PLATFORM_SUPPORT[ContentType.VIDEO] || [];
      setSelectedAccounts((prev) =>
        prev.filter((id) => {
          const acc = socialAccounts.find((a) => a.id === id);
          return acc && allowed.includes(acc.platform);
        }),
      );
      setMediaUrls([]);
      setCoverFiles({});
      setPendingMedia((prev) => {
        prev.forEach((item) => {
          if (item.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl);
        });
        return [entry];
      });
    } else {
      setCoverFiles({});
      setPendingMedia((prev) => {
        if (!mediaSpec?.multiple) {
          prev.forEach((item) => {
            if (item.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl);
          });
          return [entry];
        }
        return [...prev, entry];
      });
    }

    if (accountType === 'agency' && !clientId && video.clientId) {
      setClientId(video.clientId);
    }
  };

  /** Whether an Instagram account is among those selected. */
  const instagramSelected = () =>
    selectedAccounts.some(
      (id) => socialAccounts.find((account) => account.id === id)?.platform === 'instagram',
    );

  const selectedTikTokAccount = socialAccounts.find(
    (account) => selectedAccounts.includes(account.id) && account.platform === 'tiktok',
  );
  const selectedPinterestAccount = socialAccounts.find(
    (account) => selectedAccounts.includes(account.id) && account.platform === 'pinterest',
  );
  // One channel override per post, so only offered when exactly one Discord server is chosen.
  const selectedDiscordAccounts = socialAccounts.filter(
    (account) => selectedAccounts.includes(account.id) && account.platform === 'discord',
  );
  const selectedDiscordAccount = selectedDiscordAccounts.length === 1 ? selectedDiscordAccounts[0] : undefined;
  const isTikTokPhotoPost =
    contentType === ContentType.IMAGE || contentType === ContentType.CAROUSEL;

  useEffect(() => {
    if (!selectedTikTokAccount?.id) {
      setTikTokCreatorInfo(null);
      setTikTokForm(INITIAL_TIKTOK_FORM_STATE);
      return;
    }

    let cancelled = false;
    setTikTokCreatorLoading(true);
    api
      .getTikTokCreatorInfo(selectedTikTokAccount.id)
      .then((res) => {
        if (!cancelled) setTikTokCreatorInfo(res.data?.data ?? res.data ?? null);
      })
      .catch(() => {
        if (!cancelled) setTikTokCreatorInfo(null);
      })
      .finally(() => {
        if (!cancelled) setTikTokCreatorLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedTikTokAccount?.id]);

  const addSelectedFiles = async (picked: File[]) => {
    if (!picked.length || !mediaSpec) return;

    setError(null);
    const files = instagramSelected() ? await Promise.all(picked.map(fitToInstagram)) : picked;
    const chosen = files.map((file) => ({ file, previewUrl: URL.createObjectURL(file) }));

    if (!mediaSpec.multiple) setCoverFiles({});
    setPendingMedia((prev) => {
      // Single-media types keep only the latest; carousel appends in pick order.
      if (mediaSpec.multiple) return [...prev, ...chosen];
      prev.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      return chosen.slice(0, 1);
    });
  };

  const handleMediaUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files || []);
    event.target.value = ''; // allow re-selecting the same file
    await addSelectedFiles(picked);
  };

  const handleGenerateWithAi = async (
    requestedMode:
      | 'generate'
      | 'rephrase'
      | 'improve'
      | 'shorten'
      | 'elaborate'
      | 'engaging'
      | 'professional'
      | 'casual'
      | 'hashtags' = 'generate',
  ) => {
    const composeCost = aiCredits?.costs?.compose ?? 1;
    if (aiCredits && !aiCredits.unlimited && aiCredits.totalAvailable < composeCost) {
      setBuyAiCreditsOpen(true);
      toast.error(`You need ${composeCost} AI credit. Buy more using your platform credits.`);
      return;
    }

    // Save snapshot so the user can 1-click Undo if they preferred the previous caption.
    if (content.trim() || hashtags.trim() || title.trim()) {
      setPreviousAiSnapshot({
        content,
        hashtags,
        title,
        firstComment,
        mentions,
        platformContent: { ...platformContent },
      });
    }

    setAiGeneratingMode(requestedMode);
    setError(null);
    try {
      // Extract resized images or video frames client-side so AI can see what is being posted.
      const mediaImages = await extractMediaFramesForAi(pendingMedia);
      const firstFile = pendingMedia[0]?.file;
      const isVideoFile = Boolean(firstFile?.type.startsWith('video/'));

      const res = await api.composePostWithAi({
        prompt: aiPrompt.trim() || undefined,
        existingCaption: content.trim() || undefined,
        mode: requestedMode,
        captionType: aiCaptionType,
        contentType,
        socialAccountIds: selectedAccounts,
        clientId: clientId || undefined,
        tailorPerAccount: aiTailorPerAccount && selectedAccounts.length > 1,
        mediaImages: mediaImages.length > 0 ? mediaImages : undefined,
        mediaUrls: mediaUrls.length > 0 ? mediaUrls : undefined,
        mediaMeta:
          pendingMedia.length > 0
            ? {
                kind: isVideoFile
                  ? 'video'
                  : contentType === ContentType.CAROUSEL
                    ? 'carousel'
                    : 'image',
                fileName: firstFile?.name,
                durationSeconds: isVideoFile && videoSeconds > 0 ? Math.round(videoSeconds) : undefined,
                count: pendingMedia.length,
              }
            : undefined,
      });

      const data = res.data?.data ?? res.data;
      if (requestedMode !== 'hashtags' && data?.caption) {
        setContent(data.caption);
      }
      if (Array.isArray(data?.hashtags) && data.hashtags.length > 0) {
        setHashtags(data.hashtags.join(', '));
      }
      if (data?.title && requestedMode === 'generate' && (showInlineTitle || !title.trim())) {
        setTitle(data.title);
      }
      if (data?.firstComment && (requestedMode === 'generate' || requestedMode === 'hashtags') && !firstComment.trim()) {
        setFirstComment(data.firstComment);
      }
      if (Array.isArray(data?.mentions) && data.mentions.length > 0 && !mentions.trim()) {
        setMentions(data.mentions.join(', '));
      }
      if (requestedMode !== 'hashtags' && data?.perAccountCaptions && Object.keys(data.perAccountCaptions).length > 0) {
        setPlatformContent((prev) => ({ ...prev, ...data.perAccountCaptions }));
      }
      if (data?.aiCredits) {
        setAiCredits(data.aiCredits);
        window.dispatchEvent(new Event('ai-credits-updated'));
      }

      const modeSuccessLabel: Record<string, string> = {
        generate: 'Generated caption & hashtags',
        rephrase: 'Rephrased caption',
        improve: 'Improved caption',
        shorten: 'Shortened caption',
        elaborate: 'Elaborated caption',
        engaging: 'Made caption more engaging',
        professional: 'Rewrote in a professional tone',
        casual: 'Rewrote in a casual tone',
        hashtags: 'Generated fresh hashtags',
      };
      const details: string[] = [];
      if (data?.usedVision) details.push(isVideoFile ? 'video frames' : 'image');
      if (data?.trainedAccountsUsed?.length) {
        details.push(
          `${data.trainedAccountsUsed.length} trained account${data.trainedAccountsUsed.length === 1 ? '' : 's'}`,
        );
      } else if (data?.historyPostsUsed > 0) {
        details.push('brand history');
      }
      toast.success(
        `${modeSuccessLabel[requestedMode] || 'AI updated post'}${details.length ? ` using ${details.join(' + ')}` : ''} (${data?.creditsUsed ?? composeCost} AI credit).`,
      );
      if (requestedMode === 'generate') {
        setActiveOptionModal(null);
      }
    } catch (err: any) {
      const msg = err?.response?.data?.message || 'AI generation failed. Please try again.';
      setError(msg);
      toast.error(msg);
    } finally {
      setAiGeneratingMode(null);
    }
  };

  /** Put something from the AI history back into the composer; Undo AI restores what was there. */
  const handleUseAiHistory = (entry: AiHistoryEntry, part: AiHistoryPart) => {
    setPreviousAiSnapshot({
      content,
      hashtags,
      title,
      firstComment,
      mentions,
      platformContent: { ...platformContent },
    });
    const all = part === 'all';
    if ((all || part === 'caption') && entry.caption) setContent(entry.caption);
    if ((all || part === 'title') && entry.title) setTitle(entry.title);
    if ((all || part === 'hashtags') && entry.hashtags.length) setHashtags(entry.hashtags.join(', '));
    if ((all || part === 'firstComment') && entry.firstComment) setFirstComment(entry.firstComment);
    if (all && entry.mentions.length) setMentions(entry.mentions.join(', '));
    if (all && Object.keys(entry.perAccountCaptions || {}).length) {
      setPlatformContent((prev) => ({ ...prev, ...entry.perAccountCaptions }));
    }
    toast.success(
      part === 'all'
        ? 'Added from AI history'
        : `${{ caption: 'Caption', title: 'Title', hashtags: 'Hashtags', firstComment: 'First comment' }[part]} added from AI history`,
    );
    if (all) setAiHistoryOpen(false);
  };

  const handleUndoAi = () => {
    if (!previousAiSnapshot) return;
    setContent(previousAiSnapshot.content);
    setHashtags(previousAiSnapshot.hashtags);
    setTitle(previousAiSnapshot.title);
    setFirstComment(previousAiSnapshot.firstComment);
    setMentions(previousAiSnapshot.mentions);
    setPlatformContent(previousAiSnapshot.platformContent);
    setPreviousAiSnapshot(null);
    toast.success('Restored previous caption.');
  };

  /** Upload everything chosen, in the order shown. Returns the stored URLs. */
  const uploadPendingMedia = async (): Promise<string[]> => {
    if (pendingMedia.length === 0) return [];
    setUploading(true);
    try {
      const urls: string[] = [];
      // Sequential on purpose: the carousel order is the order these are stored in.
      for (const item of pendingMedia) {
        if (item.existingUrl) {
          urls.push(item.existingUrl);
        } else {
          const response = await api.uploadMedia(item.file);
          urls.push(response.data.url);
        }
      }
      return urls;
    } finally {
      setUploading(false);
    }
  };

  /** Upload the chosen cover for the first video, if there is one. A failure only loses the cover. */
  const uploadCover = async (): Promise<{ coverUrl?: string; coverAtSec?: number }> => {
    const index = pendingMedia.findIndex((item) => item.file.type.startsWith('video/'));
    const chosen = index >= 0 ? coverFiles[index] : undefined;
    if (!chosen) return {};
    try {
      const response = await api.uploadMedia(chosen.file);
      return { coverUrl: response.data.url, coverAtSec: chosen.atSec };
    } catch {
      return {};
    }
  };

  /** Load a reused library asset through the media proxy on demand before opening the editor. */
  const openMediaEditor = async (index: number) => {
    const item = pendingMedia[index];
    if (!item) return;
    if (item.existingUrl && item.file.size === 0) {
      setLoadingEditorIndex(index);
      try {
        const { data } = await api.fetchMediaBlob(item.existingUrl);
        const blob =
          data instanceof Blob
            ? data
            : new Blob([data], { type: item.file.type || 'video/mp4' });
        const loadedFile = new File([blob], item.file.name || 'media', {
          type: blob.type || item.file.type || 'video/mp4',
        });
        setPendingMedia((prev) =>
          prev.map((entry, i) => (i === index ? { ...entry, file: loadedFile } : entry)),
        );
        setEditingIndex(index);
      } catch {
        setError('Could not load this media into the editor.');
      } finally {
        setLoadingEditorIndex(null);
      }
      return;
    }
    setEditingIndex(index);
  };

  /** Swap an item for its edited version, releasing the old preview. */
  const handleEditedMedia = (file: File, cover?: File, coverAtSec = 0) => {
    if (editingIndex === null) return;
    const index = editingIndex;
    setCoverFiles((prev) => {
      const next = { ...prev };
      if (cover) next[index] = { file: cover, atSec: coverAtSec };
      else delete next[index];
      return next;
    });
    setPendingMedia((prev) =>
      prev.map((item, i) => {
        if (i !== editingIndex) return item;
        if (item.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl);
        return { file, previewUrl: URL.createObjectURL(file) };
      }),
    );
    setEditingIndex(null);
  };

  /**
   * Move one media item to a new position. Platforms publish in this order (a
   * carousel's first slide, a thread's first image), and media past a platform's
   * limit is dropped from the end, so the order decides what goes out.
   */
  const handleMoveMedia = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= pendingMedia.length || to >= pendingMedia.length) {
      return;
    }
    const move = <T,>(list: T[]) => moveItem(list, from, to);
    setPendingMedia((prev) => move(prev));
    // Stored URLs line up with pendingMedia by position, when there are any.
    setMediaUrls((prev) => (prev.length === pendingMedia.length ? move(prev) : prev));
    // Covers are kept by position too: carry each one to its item's new place.
    setCoverFiles((prev) => {
      const order = move(pendingMedia.map((_, i) => i));
      const next: typeof prev = {};
      order.forEach((oldIndex, newIndex) => {
        if (prev[oldIndex]) next[newIndex] = prev[oldIndex];
      });
      return next;
    });
  };

  const mediaReorder = useMediaReorder(handleMoveMedia);

  const handleRemoveMedia = (index: number) => {
    const removed = pendingMedia[index];
    if (removed && removed.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(removed.previewUrl);
    }
    // Covers are kept by position, so any removal would leave them on the wrong item.
    setCoverFiles({});
    setPendingMedia((prev) => prev.filter((_, i) => i !== index));

    // Anything newly stored server-side (only after a failed submit) is cleaned up too,
    // but never delete an existing library video that belongs to earlier posts.
    const storedUrl = mediaUrls[index];
    setMediaUrls((prev) => prev.filter((_, i) => i !== index));
    if (storedUrl && !removed?.existingUrl) {
      api.deleteMedia(storedUrl).catch((err) => {
        console.warn('Could not delete removed media:', err);
      });
    }
  };

  // Returns an error string if the current media doesn't satisfy the content type.
  const validateMedia = (): string | null => {
    if (mediaSpec) {
      if (pendingMedia.length < mediaSpec.min) {
        return contentType === ContentType.CAROUSEL
          ? 'A carousel needs at least 2 images.'
          : `Please upload ${mediaSpec.label.toLowerCase()} for a ${contentType} post.`;
      }
    }
    if (selectedTikTokAccount) {
      if (
        tiktokCreatorInfo &&
        videoSeconds > 0 &&
        videoSeconds > tiktokCreatorInfo.maxVideoPostDurationSec
      ) {
        return `Video length (${Math.round(videoSeconds)}s) exceeds this TikTok account's ${tiktokCreatorInfo.maxVideoPostDurationSec}s limit.`;
      }
      const tiktokErr = validateTikTokSettings(tiktokForm, tiktokCreatorInfo);
      if (tiktokErr) return tiktokErr;
    }
    return null;
  };

  const handleSaveDraft = async () => {
    const mediaError = validateMedia();
    if (mediaError) {
      setError(mediaError);
      return;
    }
    setLoading(true);
    setError(null);

    try {
      // Media is uploaded here, at confirm time — not when it was picked.
      const uploadedUrls = await uploadPendingMedia();
      setMediaUrls(uploadedUrls);

      const postData = {
        title: title || undefined,
        content,
        clientId: clientId || undefined,
        engagementId: engagementId || undefined,
        socialAccountIds: selectedAccounts,
        contentType,
        mediaUrls: uploadedUrls,
        hashtags: hashtags.split(',').map(h => h.trim()).filter(h => h),
        mentions: mentions.split(',').map(m => m.trim()).filter(m => m),
        linkUrl: linkUrl || undefined,
        firstComment: firstComment || undefined,
        ...(threadPayload ? { thread: threadPayload } : {}),
        categoryId: categoryId || undefined,
        expiresAt: expiresAt || undefined,
        platformContent,
        shareToStory: canAlsoShareToStory && shareToStory,
        ...(selectedTikTokAccount
          ? { tiktokOptions: toTikTokOptionsPayload(tiktokForm, isTikTokPhotoPost) }
          : {}),
        ...(selectedPinterestAccount && pinterestBoardId ? { pinterestBoardId } : {}),
        ...(selectedDiscordAccount && discordChannelId ? { discordChannelId } : {}),
        ...(await uploadCover()),
      };

      const created = await api.createPost(postData);
      await fulfilSelectedPlan(created.data?.id);
      setSuccess(true);
      // A saved draft would be lost from sight on the default Published tab.
      setTimeout(() => router.push(`/posts?status=${created.data?.status ?? PostStatus.DRAFT}`), 1500);
    } catch (err: any) {
      console.error('Error creating post:', err);
      setError(err.response?.data?.message || 'Failed to create post');
    } finally {
      setLoading(false);
    }
  };

  /** Save the post as a draft and send it straight to the approvers' queue. */
  const handleSubmitForApproval = async () => {
    const mediaError = validateMedia();
    if (mediaError) {
      setError(mediaError);
      return;
    }
    setLoading(true);
    setError(null);

    try {
      const uploadedUrls = await uploadPendingMedia();
      setMediaUrls(uploadedUrls);

      const created = await api.createPost({
        title: title || undefined,
        content,
        clientId: clientId || undefined,
        engagementId: engagementId || undefined,
        socialAccountIds: selectedAccounts,
        contentType,
        mediaUrls: uploadedUrls,
        hashtags: hashtags.split(',').map(h => h.trim()).filter(h => h),
        mentions: mentions.split(',').map(m => m.trim()).filter(m => m),
        linkUrl: linkUrl || undefined,
        firstComment: firstComment || undefined,
        ...(threadPayload ? { thread: threadPayload } : {}),
        categoryId: categoryId || undefined,
        expiresAt: expiresAt || undefined,
        platformContent,
        shareToStory: canAlsoShareToStory && shareToStory,
        ...(selectedTikTokAccount
          ? { tiktokOptions: toTikTokOptionsPayload(tiktokForm, isTikTokPhotoPost) }
          : {}),
        ...(selectedPinterestAccount && pinterestBoardId ? { pinterestBoardId } : {}),
        ...(selectedDiscordAccount && discordChannelId ? { discordChannelId } : {}),
        ...(await uploadCover()),
      });

      const postId = created.data?.id;
      if (!postId) throw new Error('The post was saved but no id came back, so it could not be submitted.');

      await fulfilSelectedPlan(postId);
      await api.submitForApproval(postId);
      setSuccess(true);
      setTimeout(() => router.push(`/posts?status=${PostStatus.PENDING_APPROVAL}`), 1500);
    } catch (err: any) {
      console.error('Error submitting post for approval:', err);
      setError(err.response?.data?.message || err.message || 'Failed to submit the post for approval');
    } finally {
      setLoading(false);
    }
  };

  /**
   * Create the post and push it to the selected accounts immediately — unless a
   * category is selected, in which case the post joins that category's queue
   * instead and goes out at its next slot, same as any other queued post.
   *
   * Two calls rather than one for the immediate path: the post has to exist
   * before it can be published, and keeping them separate means a publish
   * failure leaves a saved draft to retry from instead of losing the content.
   */
  const finishDeliverPrompt = async (markDelivered: boolean) => {
    if (!deliverPrompt) return;
    setDelivering(true);
    try {
      if (markDelivered) await api.markEngagementDeliveredFromWorkspace(deliverPrompt.id);
      router.push(deliverPrompt.next);
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || 'Could not mark the work as delivered');
      setDeliverPrompt(null);
    } finally {
      setDelivering(false);
    }
  };

  const handlePublishNow = async () => {
    const mediaError = validateMedia();
    if (mediaError) {
      setError(mediaError);
      setShowPublishDialog(false);
      return;
    }

    setPublishing(true);
    setError(null);
    setPublishResult(null);

    try {
      const uploadedUrls = await uploadPendingMedia();
      setMediaUrls(uploadedUrls);

      const created = await api.createPost({
        title: title || undefined,
        content,
        clientId: clientId || undefined,
        engagementId: engagementId || undefined,
        socialAccountIds: selectedAccounts,
        contentType,
        mediaUrls: uploadedUrls,
        hashtags: hashtags.split(',').map(h => h.trim()).filter(h => h),
        mentions: mentions.split(',').map(m => m.trim()).filter(m => m),
        linkUrl: linkUrl || undefined,
        firstComment: firstComment || undefined,
        ...(threadPayload ? { thread: threadPayload } : {}),
        categoryId: categoryId || undefined,
        platformContent,
        shareToStory: canAlsoShareToStory && shareToStory,
        ...(selectedTikTokAccount
          ? { tiktokOptions: toTikTokOptionsPayload(tiktokForm, isTikTokPhotoPost) }
          : {}),
        ...(selectedPinterestAccount && pinterestBoardId ? { pinterestBoardId } : {}),
        ...(selectedDiscordAccount && discordChannelId ? { discordChannelId } : {}),
        ...(await uploadCover()),
      });

      const postId = created.data?.id;
      if (!postId) {
        throw new Error('The post was saved but no id came back, so it could not be published.');
      }

      await fulfilSelectedPlan(postId);

      if (categoryId) {
        // Queued, not published: the category's own slots decide when this
        // goes out, the same as every other post waiting in that pool.
        setShowPublishDialog(false);
        setSuccess(true);
        setTimeout(() => router.push(`/posts?status=${PostStatus.APPROVED}`), 1500);
        return;
      }

      const result = await api.publishPostNow(postId, { background: true });
      const data = result.data;

      if (data?.queued) {
        const postLabel =
          title.trim() ||
          content
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find(Boolean)
            ?.slice(0, 60) ||
          'Post';
        trackBackgroundPublish({
          postId,
          postTitle: postLabel,
          channels: data.channels || [],
        });
        setShowPublishDialog(false);
        // Clear pending edits before navigating so the leave-page guard doesn't block.
        router.push(`/posts/${postId}`);
        return;
      }

      const outcome = {
        success: data?.success ?? 0,
        failed: data?.failed ?? 0,
        results: data?.results ?? [],
      };
      setPublishResult(outcome);

      // Out on every channel for a tagged job: ask whether the work is done rather
      // than assuming it. Anything less than that is left for the Engagements page.
      const job = engagementId ? openEngagements.find((e) => e.id === engagementId) : undefined;
      if (job && outcome.success > 0 && outcome.failed === 0) {
        setShowPublishDialog(false);
        setDeliverPrompt({ id: job.id, title: job.title ?? 'this job', next: `/posts?status=${PostStatus.PUBLISHED}` });
        return;
      }

      // A partial failure keeps the dialog open: the draft is saved either way, and the
      // per-platform errors are the only place the reason is visible.
      if (outcome.failed === 0) {
        setShowPublishDialog(false);
        setSuccess(true);
        setTimeout(() => router.push(`/posts?status=${PostStatus.PUBLISHED}`), 1500);
      }
    } catch (err: any) {
      console.error('Error publishing post:', err);
      setError(err.response?.data?.message || err.message || 'Failed to publish post');
      setShowPublishDialog(false);
    } finally {
      setPublishing(false);
    }
  };

  const handleSchedulePost = async () => {
    if (!scheduledFor) {
      setError('Please select a schedule date and time');
      return;
    }

    const mediaError = validateMedia();
    if (mediaError) {
      setError(mediaError);
      setShowScheduleDialog(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const uploadedUrls = await uploadPendingMedia();
      setMediaUrls(uploadedUrls);

      const scheduleData = {
        title: title || undefined,
        content,
        clientId: clientId || undefined,
        engagementId: engagementId || undefined,
        platforms: selectedAccounts,
        scheduledFor: scheduledFor.toISOString(),
        mediaUrls: uploadedUrls,
        contentType: contentType,
        hashtags: hashtags.split(',').map(h => h.trim()).filter(h => h),
        mentions: mentions.split(',').map(m => m.trim()).filter(m => m),
        linkUrl: linkUrl || undefined,
        firstComment: firstComment || undefined,
        ...(threadPayload ? { thread: threadPayload } : {}),
        frequency,
        timezone,
        platformContent,
        shareToStory: canAlsoShareToStory && shareToStory,
        ...(selectedTikTokAccount
          ? { tiktokOptions: toTikTokOptionsPayload(tiktokForm, isTikTokPhotoPost) }
          : {}),
        ...(selectedPinterestAccount && pinterestBoardId ? { pinterestBoardId } : {}),
        ...(selectedDiscordAccount && discordChannelId ? { discordChannelId } : {}),
        ...(await uploadCover()),
      };

      const scheduled = await api.schedulePost(scheduleData);
      await fulfilSelectedPlan(scheduled.data?.id || scheduled.data?.post?.id);
      setSuccess(true);
      setShowScheduleDialog(false);
      // Scheduled, unless the organization needs approval first: then it is waiting in
      // that tab, and sending someone to an empty Scheduled tab would look like it was lost.
      const landedIn =
        (scheduled.data?.status ?? scheduled.data?.post?.status) === PostStatus.PENDING_APPROVAL
          ? PostStatus.PENDING_APPROVAL
          : PostStatus.SCHEDULED;
      // Scheduled for a job: the creator's part is done once it is lined up, so ask
      // now rather than leaving it to the moment it goes out, when nobody is here.
      const job = engagementId ? openEngagements.find((e) => e.id === engagementId) : undefined;
      if (job) {
        setSuccess(false);
        setDeliverPrompt({ id: job.id, title: job.title ?? 'this job', next: `/posts?status=${landedIn}` });
        return;
      }
      setTimeout(() => router.push(`/posts?status=${landedIn}`), 1500);
    } catch (err: any) {
      console.error('Error scheduling post:', err);
      setError(err.response?.data?.message || 'Failed to schedule post');
    } finally {
      setLoading(false);
    }
  };

  const tiktokValidationError = selectedTikTokAccount
    ? validateTikTokSettings(tiktokForm, tiktokCreatorInfo)
    : null;

  const selectableAccounts = supportedAccounts.filter((account) => !account.isOverPlanLimit);
  const allSelectableChosen =
    selectableAccounts.length > 0 &&
    selectableAccounts.every((account) => selectedAccounts.includes(account.id));

  // YouTube and Pinterest benefit directly from a title; show it inline only when
  // one of them is selected, otherwise keep it in the icon toolbar popup.
  const showInlineTitle = selectedPlatformMeta.some(({ account }) =>
    ['youtube', 'pinterest'].includes(account.platform),
  );

  const hashtagCount = asList(hashtags).length;
  const mentionCount = asList(mentions).length;

  const hasChannelOptions =
    contentPlans.length > 0 ||
    openEngagements.length > 0 ||
    clients.length > 0 ||
    (needsApproval && !selectedPlanId) ||
    canAlsoShareToStory ||
    Boolean(selectedTikTokAccount) ||
    Boolean(selectedPinterestAccount);

  const activePreviewEntry =
    selectedPlatformMeta.find(({ account }) => account.id === activePreviewId) ||
    selectedPlatformMeta[0] ||
    null;

  const hasStartedPost =
    Boolean(content.trim()) ||
    pendingMedia.length > 0 ||
    mediaUrls.length > 0 ||
    selectedAccounts.length > 0;
  const mediaValidationMessage = validateMedia();
  const readinessHint = !hasStartedPost
    ? null
    : !content.trim()
      ? 'Add a caption to publish or schedule.'
      : mediaValidationMessage ||
        (selectedAccounts.length === 0
          ? 'Pick at least one account to publish or schedule (you can still save a draft).'
          : null);

  const PANEL = 'rounded-xl border border-border bg-surface p-4 sm:p-5';

  return (
    <>
      <div className="mx-auto w-full max-w-6xl">
        {/* Clean pinned action bar */}
        <div className="sticky top-16 z-20 -mx-4 mb-4 bg-canvas/95 px-4 pb-3 pt-1 backdrop-blur sm:-mx-6 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <IconButton
                label="Back to posts"
                onClick={async () => {
                  const hasWork =
                    content.trim() ||
                    title.trim() ||
                    hashtags.trim() ||
                    mentions.trim() ||
                    linkUrl.trim() ||
                    pendingMedia.length > 0 ||
                    mediaUrls.length > 0;
                  if (
                    hasWork &&
                    !(await confirm({
                      title: 'Leave without saving?',
                      message:
                        'What you have written and uploaded here will be lost. Save it as a draft first to keep it.',
                      confirmLabel: 'Leave',
                      cancelLabel: 'Stay',
                      destructive: true,
                    }))
                  ) {
                    return;
                  }
                  router.push('/posts');
                }}
              >
                <ArrowBackIcon fontSize="small" />
              </IconButton>
              <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-text">Create Post</h1>
              {aiCredits && (
                <button
                  type="button"
                  onClick={() => setBuyAiCreditsOpen(true)}
                  title="Your AI credits — click to buy more with platform credits"
                  className="ml-1 inline-flex items-center gap-1.5 rounded-full border border-brand/30 bg-brand/10 px-2.5 py-1 text-xs font-medium text-brand transition-colors hover:bg-brand/15"
                >
                  <SparkleIcon sx={{ fontSize: 14 }} />
                  <span>
                    {aiCredits.unlimited
                      ? 'Unlimited AI'
                      : `${aiCredits.totalAvailable.toLocaleString()} AI credits`}
                  </span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedPlanId && canPublishPosts ? (
                <Button
                  variant="primary"
                  icon={<ScheduleIcon fontSize="small" />}
                  loading={loading}
                  onClick={() => confirmCuts(handleSchedulePost)}
                  disabled={
                    uploading ||
                    publishing ||
                    !content.trim() ||
                    selectedAccounts.length === 0 ||
                    !scheduledFor ||
                    Boolean(tiktokValidationError)
                  }
                >
                  {loading
                    ? 'Scheduling…'
                    : `Schedule for ${
                        scheduledFor ? format(scheduledFor, 'MMM d, h:mm a') : 'the planned time'
                      }`}
                </Button>
              ) : (
                <>
                  <Button
                    onClick={() => confirmCuts(handleSaveDraft)}
                    disabled={loading || uploading || publishing || !content.trim()}
                  >
                    Save Draft
                  </Button>
                  {canPublishPosts && !categoryId && !needsApproval && (
                    <Button
                      icon={<ScheduleIcon fontSize="small" />}
                      onClick={() => confirmCuts(() => setShowScheduleDialog(true))}
                      disabled={
                        loading ||
                        uploading ||
                        publishing ||
                        !content.trim() ||
                        selectedAccounts.length === 0 ||
                        Boolean(tiktokValidationError)
                      }
                    >
                      Schedule
                    </Button>
                  )}
                  {canPublishPosts && needsApproval && (
                    <Button
                      variant="primary"
                      icon={<SendIcon fontSize="small" />}
                      loading={loading}
                      onClick={() => confirmCuts(() => {
                        const mediaError = validateMedia();
                        if (mediaError) {
                          setError(mediaError);
                          return;
                        }
                        if (scheduledFor) {
                          if (scheduledFor.getTime() <= Date.now()) {
                            setError(
                              'That time has already passed. Pick a later time, or clear it to publish as soon as it is approved.',
                            );
                            return;
                          }
                          handleSchedulePost();
                        } else {
                          handleSubmitForApproval();
                        }
                      })}
                      disabled={
                        loading ||
                        uploading ||
                        publishing ||
                        !content.trim() ||
                        selectedAccounts.length === 0 ||
                        Boolean(tiktokValidationError)
                      }
                    >
                      Submit for approval
                    </Button>
                  )}
                  {canPublishPosts && !needsApproval && (
                    <Button
                      variant="primary"
                      icon={<SendIcon fontSize="small" />}
                      loading={publishing}
                      onClick={() => confirmCuts(() => setShowPublishDialog(true))}
                      disabled={
                        loading ||
                        uploading ||
                        !content.trim() ||
                        selectedAccounts.length === 0 ||
                        Boolean(tiktokValidationError)
                      }
                    >
                      {publishing
                        ? 'Publishing…'
                        : categoryId
                          ? 'Add to Queue'
                          : 'Publish Now'}
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>

          {readinessHint && (
            <p className="mt-2 text-xs text-text-muted">{readinessHint}</p>
          )}
        </div>

        {error && (
          <Alert tone="danger" className="mb-4" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {success && (
          <Alert tone="success" className="mb-4">
            Post created successfully! Redirecting...
          </Alert>
        )}

        <div className="grid items-start gap-5 lg:grid-cols-12">
          {/* Left: Single streamlined composer card */}
          <div className={`${PANEL} space-y-5 lg:col-span-7`}>
            {/* 1. Post type */}
            <div>
              <div
                role="radiogroup"
                aria-label="Post type"
                className="flex flex-wrap gap-1.5"
              >
                {(
                  [
                    [ContentType.IMAGE, 'Image', <ImageIcon key="i" sx={{ fontSize: 16 }} />],
                    [ContentType.VIDEO, 'Video', <VideocamIcon key="v" sx={{ fontSize: 16 }} />],
                    [ContentType.REEL, 'Reel', <ReelIcon key="r" sx={{ fontSize: 16 }} />],
                    [ContentType.CAROUSEL, 'Carousel', <CarouselIcon key="c" sx={{ fontSize: 16 }} />],
                    [ContentType.STORY, 'Story', <StoryIcon key="s" sx={{ fontSize: 16 }} />],
                    [ContentType.TEXT, 'Text', <TextFieldsIcon key="t" sx={{ fontSize: 16 }} />],
                  ] as const
                ).map(([value, label, icon]) => {
                  const selected = contentType === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => handleContentTypeChange(value)}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors',
                        selected
                          ? 'border-brand bg-brand/10 text-brand'
                          : 'border-border bg-transparent text-text-muted hover:bg-surface-muted hover:text-text',
                      )}
                    >
                      {icon}
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. Channels */}
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-[13px] font-medium text-text">
                  Post to
                  {selectedAccounts.length > 0 && (
                    <span className="ml-1.5 text-xs font-normal text-text-muted">
                      ({selectedAccounts.length} selected)
                    </span>
                  )}
                </p>
                {selectableAccounts.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      handleAccountChange(
                        allSelectableChosen ? [] : selectableAccounts.map((a) => a.id),
                      )
                    }
                    className="text-xs font-medium text-brand hover:underline"
                  >
                    {allSelectableChosen ? 'Clear all' : 'Select all'}
                  </button>
                )}
              </div>

              {accountsLoading ? (
                <p className="text-xs text-text-muted">Loading accounts…</p>
              ) : supportedAccounts.length === 0 ? (
                <p className="text-xs text-text-muted">
                  {socialAccounts.length === 0
                    ? 'No social accounts connected yet.'
                    : `None of your connected accounts support ${contentType} posts.`}
                </p>
              ) : (
                <>
                <SocialSetsBar
                  accounts={supportedAccounts.map((account) => ({
                    id: account.id,
                    platform: account.platform,
                    accountName: account.accountName,
                    disabled: Boolean(account.isOverPlanLimit),
                  }))}
                  selected={selectedAccounts}
                  onSelect={handleAccountChange}
                  clientId={clientId || null}
                />
                <div className="flex flex-wrap gap-2">
                  {supportedAccounts.map((account) => {
                    const meta = getPlatform(account.platform);
                    const accountOverLimit = Boolean(account.isOverPlanLimit);
                    const selected = selectedAccounts.includes(account.id);
                    const isTrained = Boolean(
                      account.metadata?.aiProfile?.trainedAt ||
                        account.metadata?.aiProfile?.brandVoice,
                    );

                    return (
                      <div
                        key={account.id}
                        className={cn(
                          'inline-flex items-center rounded-full border text-[13px] transition-colors',
                          accountOverLimit
                            ? 'border-dashed border-border text-text-subtle'
                            : selected
                              ? 'border-brand bg-brand/10 font-medium text-text'
                              : 'border-border text-text-muted hover:bg-surface-sunken',
                        )}
                      >
                        <button
                          type="button"
                          disabled={accountOverLimit}
                          aria-pressed={selected}
                          title={
                            accountOverLimit
                              ? 'Not covered by your plan — upgrade to post here'
                              : meta
                                ? `${meta.name} · ${meta.maxTextLength.toLocaleString()} characters`
                                : account.platform
                          }
                          onClick={() => {
                            const next = selected
                              ? selectedAccounts.filter((id) => id !== account.id)
                              : [...selectedAccounts, account.id];
                            handleAccountChange(next);
                            if (!selected) setActivePreviewId(account.id);
                          }}
                          className={cn(
                            'inline-flex items-center gap-1.5 py-1 pl-3 pr-2',
                            accountOverLimit && 'cursor-not-allowed',
                          )}
                        >
                          <PlatformIcon
                            platform={account.platform}
                            sx={{
                              fontSize: 16,
                              color: getPlatformColor(account.platform),
                              ...((accountOverLimit || !selected) && {
                                filter: 'grayscale(1)',
                                opacity: 0.6,
                              }),
                            }}
                          />
                          {account.accountName}
                          {selected && (
                            <CheckCircleIcon sx={{ fontSize: 14 }} className="text-brand" />
                          )}
                        </button>
                        {!accountOverLimit && (
                          <button
                            type="button"
                            onClick={() => setTrainingAccount(account)}
                            title={
                              isTrained
                                ? `${account.accountName} AI is trained — click to view or retrain`
                                : `Train AI voice for ${account.accountName}`
                            }
                            aria-label={`Train AI for ${account.accountName}`}
                            className={cn(
                              'mr-1 inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors',
                              isTrained
                                ? 'bg-brand/15 text-brand hover:bg-brand/25'
                                : 'text-text-subtle hover:bg-surface-muted hover:text-brand',
                            )}
                          >
                            <SparkleIcon sx={{ fontSize: 13 }} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                </>
              )}
              {supportedAccounts.length > 0 && (
                <p className="mt-1.5 text-[11px] text-text-muted">
                  Click the <SparkleIcon sx={{ fontSize: 12 }} className="inline text-brand" /> icon on
                  any account to train its own AI voice separately.
                </p>
              )}
            </div>

            {/* 3. Caption (+ AI Writer + inline Title when YouTube / Pinterest is chosen) */}
            <div className="space-y-3">
              {showInlineTitle && (
                <Input
                  label="Title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Give your video or Pin a clear title"
                />
              )}

              <div>
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <label className="mr-auto text-[13px] font-medium text-text">
                    Caption <span className="text-danger">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setActiveOptionModal('ai')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-brand/30 bg-brand/10 px-2.5 py-1 text-xs font-medium text-brand transition-colors hover:bg-brand/15"
                  >
                    <SparkleIcon sx={{ fontSize: 14 }} />
                    AI Write
                  </button>
                  <Tooltip title="AI history: reuse past captions, titles and hashtags">
                    <button
                      type="button"
                      aria-label="AI history"
                      onClick={() => setAiHistoryOpen(true)}
                      className="inline-flex size-7 items-center justify-center rounded-lg border border-border bg-surface text-text-muted transition-colors hover:border-brand/40 hover:bg-brand/5 hover:text-brand"
                    >
                      <HistoryIcon sx={{ fontSize: 16 }} />
                    </button>
                  </Tooltip>
                </div>

                <Textarea
                  rows={5}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  onSelect={(e) => {
                    captionCaret.current = e.currentTarget.selectionStart;
                  }}
                  placeholder="Write your caption here, or click AI Write above to generate caption & hashtags…"
                  required
                  error={
                    overLimit.length > 0
                      ? `Too long for ${overLimit.map(({ meta }) => meta.name).join(', ')} — over by ${
                          composedContent.length - tightestLimit!
                        } characters. Publishing would truncate it.`
                      : undefined
                  }
                  hint={
                    tightestLimit === null
                      ? undefined
                      : overLimit.length > 0
                        ? undefined
                        : `${composedContent.length} / ${tightestLimit.toLocaleString()} characters${
                            composedContent.length !== content.length
                              ? ' (including hashtags & mentions)'
                              : ''
                          }`
                  }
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

                {/* 1-click follow-up AI refine toolbar once a caption exists */}
                {content.trim().length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-text-muted">
                      <SparkleIcon sx={{ fontSize: 13 }} className="text-brand" />
                      Refine:
                    </span>
                    {(
                      [
                        ['rephrase', 'Rephrase'],
                        ['shorten', 'Shorten'],
                        ['elaborate', 'Elaborate'],
                        ['engaging', 'More engaging'],
                        ['professional', 'Professional'],
                        ['casual', 'Casual'],
                        ['hashtags', '+ Hashtags'],
                      ] as const
                    ).map(([modeKey, label]) => (
                      <button
                        key={modeKey}
                        type="button"
                        disabled={aiGenerating}
                        onClick={() => handleGenerateWithAi(modeKey)}
                        title={`${label} with AI (${aiCredits?.costs?.compose ?? 1} AI credit)`}
                        className={cn(
                          'rounded-full border border-border bg-surface px-2.5 py-0.5 text-[11.5px] font-medium text-text-muted transition-colors hover:border-brand/40 hover:bg-brand/5 hover:text-brand disabled:opacity-50',
                          aiGeneratingMode === modeKey && 'border-brand bg-brand/10 text-brand',
                        )}
                      >
                        {aiGeneratingMode === modeKey ? `${label}…` : label}
                      </button>
                    ))}
                    {previousAiSnapshot && !aiGenerating && (
                      <button
                        type="button"
                        onClick={handleUndoAi}
                        className="ml-auto text-[11.5px] font-medium text-text-muted underline-offset-2 hover:text-text hover:underline"
                      >
                        Undo AI
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* 4. Media upload (right inside the composer) */}
            {mediaSpec && (
              <div>
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDraggingMedia(true);
                  }}
                  onDragLeave={() => setDraggingMedia(false)}
                  onDrop={async (e) => {
                    e.preventDefault();
                    setDraggingMedia(false);
                    const dropped = Array.from(e.dataTransfer.files || []);
                    await addSelectedFiles(dropped);
                  }}
                  className={cn(
                    'flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-4 py-5 text-center transition-colors',
                    draggingMedia
                      ? 'border-brand bg-brand/5'
                      : 'border-border bg-surface-muted/30 hover:border-text-subtle',
                  )}
                >
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <label
                      className={cn(
                        'inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface px-3.5 py-2 text-sm font-medium text-text transition-colors hover:bg-surface-muted',
                        uploading && 'pointer-events-none opacity-50',
                      )}
                    >
                      <CloudUploadIcon fontSize="small" />
                      {uploading
                        ? 'Uploading…'
                        : pendingMedia.length > 0 && !mediaSpec.multiple
                          ? `Replace ${mediaSpec.label}`
                          : `Upload ${mediaSpec.label}`}
                      <input
                        type="file"
                        hidden
                        accept={mediaSpec.accept}
                        multiple={mediaSpec.multiple}
                        onChange={handleMediaUpload}
                      />
                    </label>

                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<PhotoLibraryIcon fontSize="small" />}
                      onClick={() => setStockOpen(true)}
                    >
                      {contentType === ContentType.VIDEO || contentType === ContentType.REEL
                        ? 'Uploaded videos'
                        : 'Stock media & uploads'}
                    </Button>
                  </div>

                  <p
                    className={cn(
                      'text-xs',
                      overMediaLimit.length > 0 ? 'text-danger' : 'text-text-muted',
                    )}
                  >
                    {overMediaLimit.length > 0
                      ? `${overMediaLimit
                          .map(({ meta }) => `${meta.name} accepts ${meta.maxMediaCount}`)
                          .join(', ')} — extra files will be dropped.`
                      : contentType === ContentType.CAROUSEL
                        ? `Drop or pick 2+ images (${pendingMedia.length} added)`
                        : `Drag & drop or choose a ${mediaSpec.label.toLowerCase()}`}
                  </p>
                </div>

                {pendingMedia.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-3">
                    {pendingMedia.map(({ previewUrl: url, file, existingUrl, thumbnailUrl }, i) => {
                      const isVideo = file.type.startsWith('video/');
                      const sizeMb = file.size / (1024 * 1024);

                      return (
                        <div
                          key={`${url}-${i}`}
                          {...mediaReorder.itemProps(i, pendingMedia.length > 1)}
                          className={cn(
                            'w-32 overflow-hidden rounded-xl border border-border bg-canvas transition-all',
                            mediaReorder.itemClassName(i, pendingMedia.length > 1),
                          )}
                        >
                          <div className="relative h-24 bg-black">
                            <MediaOrderControls
                              index={i}
                              count={pendingMedia.length}
                              onMove={handleMoveMedia}
                            />
                            {isVideo ? (
                              <video
                                src={url}
                                poster={thumbnailUrl}
                                muted
                                playsInline
                                preload="metadata"
                                className="block size-full object-cover"
                              />
                            ) : (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={url}
                                alt={file.name}
                                draggable={false}
                                className="block size-full object-cover"
                              />
                            )}

                            {isVideo && (
                              <PlayIcon
                                className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-white opacity-90"
                                style={{
                                  fontSize: 34,
                                  filter: 'drop-shadow(0 1px 3px rgba(0,0,0,.6))',
                                }}
                              />
                            )}

                            <IconButton
                              label={`Remove ${file.name}`}
                              onClick={() => handleRemoveMedia(i)}
                              className="absolute right-1 top-1 h-6 w-6 bg-black/55 text-white hover:bg-black/75 hover:text-white"
                            >
                              <CloseIcon style={{ fontSize: 16 }} />
                            </IconButton>
                          </div>

                          <button
                            type="button"
                            disabled={loadingEditorIndex === i}
                            onClick={() => openMediaEditor(i)}
                            className="m-1.5 flex w-[calc(100%-12px)] items-center justify-center gap-1 rounded-md bg-brand py-1 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            <TuneIcon style={{ fontSize: 15 }} />
                            {loadingEditorIndex === i
                              ? 'Loading…'
                              : isVideo
                                ? 'Edit video'
                                : 'Edit image'}
                          </button>

                          <p
                            title={file.name}
                            className="truncate px-2 pb-1.5 text-[11px] text-text-muted"
                          >
                            {existingUrl && file.size === 0
                              ? 'From library'
                              : sizeMb < 1
                                ? `${Math.round(file.size / 1024)} KB`
                                : `${sizeMb.toFixed(1)} MB`}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}

                {pendingMedia.filter((item) => item.file.type.startsWith('video/')).length > 1 && (
                  <div className="mt-3">
                    <Button size="sm" onClick={() => setTimelineOpen(true)}>
                      Join {pendingMedia.filter((i) => i.file.type.startsWith('video/')).length}{' '}
                      clips into one video
                    </Button>
                  </div>
                )}

                {overDurationLimit.length > 0 && (
                  <Alert tone="warning" className="mt-3">
                    This video is {Math.round(videoSeconds)}s.{' '}
                    {overDurationLimit
                      .map(
                        ({ meta }) =>
                          `${meta.name} allows ${
                            Math.round((meta.maxVideoSeconds as number) / 60) >= 1
                              ? `${Math.round((meta.maxVideoSeconds as number) / 60)} min`
                              : `${meta.maxVideoSeconds}s`
                          }`,
                      )
                      .join(', ')}
                    . Trim it, or those channels will reject the upload.
                  </Alert>
                )}
              </div>
            )}

            {/* 5. Minimal icon toolbar — each opens a focused popup */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {mediaSpec && (
                  <Tooltip
                    title={
                      pendingMedia.length > 0
                        ? `Media (${pendingMedia.length})`
                        : `Add ${mediaSpec.label.toLowerCase()}`
                    }
                  >
                    <button
                      type="button"
                      onClick={() => setActiveOptionModal('media')}
                      aria-label="Add media"
                      className={cn(
                        'inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                        pendingMedia.length > 0
                          ? 'border-brand/40 bg-brand/10 text-brand'
                          : 'border-border bg-surface text-text-muted hover:bg-surface-muted hover:text-text',
                      )}
                    >
                      <AddMediaIcon sx={{ fontSize: 17 }} />
                      {pendingMedia.length > 0 && (
                        <span className="tabular-nums">{pendingMedia.length}</span>
                      )}
                    </button>
                  </Tooltip>
                )}

                <Tooltip title="Add emoji">
                  <button
                    type="button"
                    onClick={() => setActiveOptionModal('emoji')}
                    aria-label="Emoji"
                    className="inline-flex h-9 items-center gap-1 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-text-muted transition-colors hover:bg-surface-muted hover:text-text"
                  >
                    <EmojiIcon sx={{ fontSize: 17 }} />
                  </button>
                </Tooltip>

                <Tooltip title={hashtagCount > 0 ? `Hashtags (${hashtagCount})` : 'Add hashtags'}>
                  <button
                    type="button"
                    onClick={() => setActiveOptionModal('hashtags')}
                    aria-label="Hashtags"
                    className={cn(
                      'inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                      hashtagCount > 0
                        ? 'border-brand/40 bg-brand/10 text-brand'
                        : 'border-border bg-surface text-text-muted hover:bg-surface-muted hover:text-text',
                    )}
                  >
                    <TagIcon sx={{ fontSize: 17 }} />
                    {hashtagCount > 0 && <span className="tabular-nums">{hashtagCount}</span>}
                  </button>
                </Tooltip>

                <Tooltip title={mentionCount > 0 ? `Mentions (${mentionCount})` : 'Add mentions'}>
                  <button
                    type="button"
                    onClick={() => setActiveOptionModal('mentions')}
                    aria-label="Mentions"
                    className={cn(
                      'inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                      mentionCount > 0
                        ? 'border-brand/40 bg-brand/10 text-brand'
                        : 'border-border bg-surface text-text-muted hover:bg-surface-muted hover:text-text',
                    )}
                  >
                    <MentionIcon sx={{ fontSize: 17 }} />
                    {mentionCount > 0 && <span className="tabular-nums">{mentionCount}</span>}
                  </button>
                </Tooltip>

                <Tooltip title={linkUrl.trim() ? 'Edit link URL' : 'Add link URL'}>
                  <button
                    type="button"
                    onClick={() => setActiveOptionModal('link')}
                    aria-label="Link URL"
                    className={cn(
                      'inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                      linkUrl.trim()
                        ? 'border-brand/40 bg-brand/10 text-brand'
                        : 'border-border bg-surface text-text-muted hover:bg-surface-muted hover:text-text',
                    )}
                  >
                    <LinkIcon sx={{ fontSize: 17 }} />
                    {linkUrl.trim() && <span className="size-1.5 rounded-full bg-brand" />}
                  </button>
                </Tooltip>

                <Tooltip title={firstComment.trim() ? 'Edit first comment' : 'Add first comment'}>
                  <button
                    type="button"
                    onClick={() => setActiveOptionModal('firstComment')}
                    aria-label="First comment"
                    className={cn(
                      'inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                      firstComment.trim()
                        ? 'border-brand/40 bg-brand/10 text-brand'
                        : 'border-border bg-surface text-text-muted hover:bg-surface-muted hover:text-text',
                    )}
                  >
                    <FirstCommentIcon sx={{ fontSize: 16 }} />
                    {firstComment.trim() && <span className="size-1.5 rounded-full bg-brand" />}
                  </button>
                </Tooltip>

                {!showInlineTitle && (
                  <Tooltip title={title.trim() ? 'Edit title' : 'Add title'}>
                    <button
                      type="button"
                      onClick={() => setActiveOptionModal('title')}
                      aria-label="Title"
                      className={cn(
                        'inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                        title.trim()
                          ? 'border-brand/40 bg-brand/10 text-brand'
                          : 'border-border bg-surface text-text-muted hover:bg-surface-muted hover:text-text',
                      )}
                    >
                      <TitleIcon sx={{ fontSize: 17 }} />
                      {title.trim() && <span className="size-1.5 rounded-full bg-brand" />}
                    </button>
                  </Tooltip>
                )}
              </div>

              <span className="text-[11px] text-text-subtle">
                {mediaSpec ? 'Media · ' : ''}Emoji · Hashtags · Mentions · Link · First comment{!showInlineTitle ? ' · Title' : ''}
              </span>
            </div>
          </div>

          {/* Right: Contextual platform options + Side-by-side Live Preview */}
          <div className="space-y-4 lg:sticky lg:top-36 lg:col-span-5">
            {hasChannelOptions && (
              <div className={`${PANEL} space-y-4`}>
                {contentPlans.length > 0 && (
                  <Select
                    label="Planned slot (optional)"
                    value={selectedPlanId}
                    onChange={(e) => handleSelectPlan(e.target.value)}
                    hint={
                      selectedPlanId
                        ? 'Scheduled time and channels come from the plan.'
                        : undefined
                    }
                  >
                    <option value="">Not filling a plan</option>
                    {contentPlans.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.title || 'Planned content'} ·{' '}
                        {new Date(plan.plannedDate).toLocaleString([], {
                          day: 'numeric',
                          month: 'short',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                        {plan.platforms?.length
                          ? ` · ${plan.platforms.map((id: string) => getPlatformName(id)).join(', ')}`
                          : ''}
                      </option>
                    ))}
                  </Select>
                )}

                {openEngagements.length > 0 && (
                  <Select
                    label="Job this post is for"
                    value={engagementId}
                    onChange={(e) => setEngagementId(e.target.value)}
                  >
                    <option value="">Not for a job</option>
                    {openEngagements.map((job) => (
                      <option key={job.id} value={job.id}>
                        {job.title ?? 'Direct engagement'}
                      </option>
                    ))}
                  </Select>
                )}

                {clients.length > 0 && (
                  <Select
                    label="Client"
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                  >
                    <option value="">None</option>
                    {clients.map((client) => (
                      <option key={client.id} value={client.id}>
                        {client.name}
                      </option>
                    ))}
                  </Select>
                )}

                {needsApproval && !selectedPlanId && (
                  <div className="rounded-xl border border-border bg-surface-muted/40 p-3.5">
                    <p className="text-sm font-semibold text-text">When should it go out?</p>
                    <p className="mt-0.5 text-xs text-text-muted">
                      Leave empty to publish as soon as a reviewer approves it.
                    </p>
                    <div className="mt-3 flex flex-col gap-3">
                      <Input
                        type="datetime-local"
                        label="Publish at (optional)"
                        value={toZonedInput(scheduledFor, timezone)}
                        onChange={(e) =>
                          setScheduledFor(
                            e.target.value ? wallTimeInZoneToUtc(e.target.value, timezone) : null,
                          )
                        }
                      />
                      <Select
                        label="Timezone"
                        value={timezone}
                        onChange={(e) => {
                          const newZone = e.target.value;
                          if (scheduledFor) {
                            setScheduledFor(
                              wallTimeInZoneToUtc(toZonedInput(scheduledFor, timezone), newZone),
                            );
                          }
                          setTimezone(newZone);
                        }}
                      >
                        {TIMEZONE_OPTIONS.map((zone) => (
                          <option key={zone} value={zone}>
                            {zone}
                          </option>
                        ))}
                      </Select>
                    </div>
                    {scheduledFor && (
                      <button
                        type="button"
                        onClick={() => setScheduledFor(null)}
                        className="mt-2 text-xs font-medium text-brand hover:underline"
                      >
                        Clear time
                      </button>
                    )}
                  </div>
                )}

                {canAlsoShareToStory && (
                  <div>
                    <Checkbox
                      checked={shareToStory}
                      onChange={setShareToStory}
                      label="Also share to Stories"
                    />
                    <p className="ml-7 text-xs text-text-muted">
                      Also posts to Stories on{' '}
                      {storyCapableAccounts.map(({ account }) => account.accountName).join(', ')}.
                    </p>
                  </div>
                )}

                {selectedTikTokAccount && (
                  <TikTokPostSettings
                    creatorInfo={tiktokCreatorInfo}
                    loading={tiktokCreatorLoading}
                    value={tiktokForm}
                    onChange={setTikTokForm}
                    isPhotoPost={isTikTokPhotoPost}
                  />
                )}

                {selectedPinterestAccount && (
                  <PinterestBoardSelector
                    accountId={selectedPinterestAccount.id}
                    accountName={selectedPinterestAccount.accountName}
                    value={pinterestBoardId}
                    onChange={setPinterestBoardId}
                    cachedBoards={selectedPinterestAccount.metadata?.boards}
                    defaultBoardId={selectedPinterestAccount.metadata?.defaultBoardId}
                  />
                )}

                {selectedDiscordAccount && (
                  <DiscordChannelSelector
                    accountId={selectedDiscordAccount.id}
                    accountName={selectedDiscordAccount.accountName}
                    value={discordChannelId}
                    onChange={setDiscordChannelId}
                  />
                )}
              </div>
            )}

            {/* Side-by-side Live Preview */}
            <div className={PANEL}>
              <div className="mb-3 flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-text">Preview</p>
                {activePreviewEntry && (() => {
                  const { account } = activePreviewEntry;
                  const customised = platformContent[account.id] !== undefined;
                  const editing = customizingAccountId === account.id;
                  return (
                    <div className="flex items-center gap-1.5">
                      {customised && <Badge tone="info">Custom</Badge>}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setCustomizingAccountId(editing ? null : account.id)}
                      >
                        {editing ? 'Done' : customised ? 'Edit text' : 'Customise'}
                      </Button>
                      {customised && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setPlatformContent(({ [account.id]: _removed, ...rest }) => rest);
                            setCustomizingAccountId(null);
                          }}
                        >
                          Reset
                        </Button>
                      )}
                    </div>
                  );
                })()}
              </div>

              {!activePreviewEntry ? (
                <div className="rounded-xl border border-dashed border-border bg-surface-muted/20 px-4 py-10 text-center">
                  <p className="text-sm text-text-muted">
                    Select an account on the left to see a live preview.
                  </p>
                </div>
              ) : (
                <>
                  {selectedPlatformMeta.length > 1 && (
                    <div className="mb-3 flex flex-wrap gap-1.5">
                      {selectedPlatformMeta.map(({ account, meta }) => {
                        const isActive = account.id === activePreviewEntry.account.id;
                        return (
                          <button
                            key={account.id}
                            type="button"
                            onClick={() => setActivePreviewId(account.id)}
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors',
                              isActive
                                ? 'border-brand bg-brand/10 font-medium text-text'
                                : 'border-border text-text-muted hover:bg-surface-muted',
                            )}
                          >
                            <PlatformIcon
                              platform={meta.id}
                              sx={{ fontSize: 14, color: meta.color }}
                            />
                            <span className="max-w-[110px] truncate">{account.accountName}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {(() => {
                    const { account, meta } = activePreviewEntry;
                    const caption = composedForAccount(account.id);
                    const tooLong = caption.length > meta.maxTextLength;
                    const editing = customizingAccountId === account.id;

                    return (
                      <>
                        {editing && (
                          <Textarea
                            rows={4}
                            autoFocus
                            fieldClassName="mb-3"
                            label={`Caption for ${meta.name}`}
                            value={contentForAccount(account.id)}
                            onChange={(e) =>
                              setPlatformContent((prev) => ({
                                ...prev,
                                [account.id]: e.target.value,
                              }))
                            }
                            error={
                              tooLong
                                ? `${caption.length} / ${meta.maxTextLength} — over by ${
                                    caption.length - meta.maxTextLength
                                  }`
                                : undefined
                            }
                            hint={
                              tooLong
                                ? undefined
                                : `${caption.length} / ${meta.maxTextLength} characters`
                            }
                          />
                        )}

                        <SocialMediaPreview
                          platform={meta.id}
                          content={caption}
                          mediaUrl={pendingMedia[0]?.previewUrl}
                          mediaIsVideo={Boolean(pendingMedia[0]?.file.type.startsWith('video/'))}
                          accountName={account.accountName}
                          accountHandle={account.accountName}
                        />
                      </>
                    );
                  })()}
                </>
              )}
            </div>
          </div>
        </div>

        <TimelineDialog
          open={timelineOpen}
          files={pendingMedia
            .filter((item) => item.file.type.startsWith('video/'))
            .map((item) => item.file)}
          onCancel={() => setTimelineOpen(false)}
          onDone={(joined) => {
            setTimelineOpen(false);
            // The clips are replaced by the sequence, not added to. Leaving the
            // originals behind means publishing the parts and the whole.
            setPendingMedia((prev) => {
              prev
                .filter((item) => item.file.type.startsWith('video/'))
                .forEach((item) => URL.revokeObjectURL(item.previewUrl));

              return [
                ...prev.filter((item) => !item.file.type.startsWith('video/')),
                { file: joined, previewUrl: URL.createObjectURL(joined) },
              ];
            });
          }}
        />

        <MediaEditorDialog
          open={editingIndex !== null}
          file={editingIndex !== null ? pendingMedia[editingIndex]?.file ?? null : null}
          onCancel={() => setEditingIndex(null)}
          onSave={handleEditedMedia}
          // Only the shapes Instagram's feed accepts, when it is one of the destinations.
          aspectRange={instagramSelected() ? [0.8, 1.91] : undefined}
        />

        <ContentCutsDialog {...cutsDialogProps} />

        <Modal
          open={showScheduleDialog}
          onClose={() => setShowScheduleDialog(false)}
          size="md"
          title="Schedule Post"
          footer={
            <>
              <Button onClick={() => setShowScheduleDialog(false)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={handleSchedulePost}
                loading={loading}
                disabled={!scheduledFor}
              >
                Schedule
              </Button>
            </>
          }
        >
          {/* A native datetime field rather than a picker widget: it is the one
              control every browser and phone already knows how to drive. */}
          <Input
            type="datetime-local"
            label="Schedule For"
            fieldClassName="mb-4"
            value={toZonedInput(scheduledFor, timezone)}
            onChange={(e) =>
              setScheduledFor(e.target.value ? wallTimeInZoneToUtc(e.target.value, timezone) : null)
            }
          />

          {/* <Select
            label="Frequency"
            fieldClassName="mb-4"
            value={frequency}
            onChange={(e) => setFrequency(e.target.value as ScheduleFrequency)}
          >
            <option value={ScheduleFrequency.ONCE}>Once</option>
            <option value={ScheduleFrequency.DAILY}>Daily</option>
            <option value={ScheduleFrequency.WEEKLY}>Weekly</option>
            <option value={ScheduleFrequency.MONTHLY}>Monthly</option>
          </Select> */}

          <Select
            label="Timezone"
            value={timezone}
            onChange={(e) => {
              const newZone = e.target.value;
              // Keep the clock numbers on screen the same, re-read in the new zone —
              // so picking UTC after typing 2:00 PM schedules for 2:00 PM UTC, not
              // the same instant relabeled.
              if (scheduledFor) {
                const wallClock = toZonedInput(scheduledFor, timezone);
                setScheduledFor(wallTimeInZoneToUtc(wallClock, newZone));
              }
              setTimezone(newZone);
            }}
          >
            {TIMEZONE_OPTIONS.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </Select>
        </Modal>

        <Modal
          open={Boolean(deliverPrompt)}
          onClose={() => !delivering && finishDeliverPrompt(false)}
          size="md"
          title="Mark work as delivered?"
          footer={
            <>
              <Button onClick={() => finishDeliverPrompt(false)} disabled={delivering}>
                Not yet
              </Button>
              <Button variant="primary" onClick={() => finishDeliverPrompt(true)} loading={delivering}>
                Mark as delivered
              </Button>
            </>
          }
        >
          <p className="text-sm text-text">
            {deliverPrompt?.next.includes(PostStatus.PUBLISHED) ? 'Your post is live.' : 'Your post is scheduled.'} Is
            the work for “{deliverPrompt?.title}” finished? The company will be told it is ready to review.
          </p>
        </Modal>

        {/* Publish Now: confirm the targets, then show the per-platform outcome */}
        <Modal
          open={showPublishDialog}
          onClose={() => !publishing && setShowPublishDialog(false)}
          size="md"
          title={
            publishResult ? 'Publishing results' : categoryId ? 'Add to category queue' : 'Publish now'
          }
          footer={
            publishResult ? (
              <Button
                variant="primary"
                onClick={() =>
                  // Where it landed: Published if anything went out, otherwise the draft
                  // that was saved first.
                  router.push(
                    publishResult.success > 0 ? `/posts?status=${PostStatus.PUBLISHED}` : '/posts',
                  )
                }
              >
                Go to Posts
              </Button>
            ) : (
              <>
                <Button onClick={() => setShowPublishDialog(false)} disabled={publishing}>
                  Cancel
                </Button>
                <Button variant="primary" onClick={handlePublishNow} loading={publishing}>
                  {publishing
                    ? 'Starting…'
                    : categoryId
                      ? 'Add to Queue'
                      : 'Publish'}
                </Button>
              </>
            )
          }
        >
          {publishResult ? (
            <div>
              <Alert tone={publishResult.success > 0 ? 'warning' : 'danger'} className="mb-4">
                {publishResult.success > 0
                  ? `Published to ${publishResult.success} of ${
                      publishResult.success + publishResult.failed
                    } accounts. The post is saved, so the rest can be retried from Posts.`
                  : 'Publishing failed. The post is saved as a draft — fix the issue below and retry from Posts.'}
              </Alert>
              {publishResult.success > 0 && engagementId && openEngagements.some((e) => e.id === engagementId) && (
                <div className="mb-4 flex items-center justify-between gap-3 rounded-lg bg-surface-muted px-3 py-2">
                  <span className="text-sm text-text">
                    {markedFromResults ? 'Marked as delivered.' : 'Mark work as delivered?'}
                  </span>
                  {!markedFromResults && (
                    <Button
                      size="sm"
                      loading={delivering}
                      onClick={async () => {
                        setDelivering(true);
                        try {
                          await api.markEngagementDeliveredFromWorkspace(engagementId);
                          setMarkedFromResults(true);
                        } catch (err: any) {
                          setError(err.response?.data?.message || err.message || 'Could not mark the work as delivered');
                        } finally {
                          setDelivering(false);
                        }
                      }}
                    >
                      Mark as delivered
                    </Button>
                  )}
                </div>
              )}
              <ul className="flex flex-col gap-2">
                {publishResult.results.map((result, index) => (
                  <li key={index} className="flex items-start gap-2">
                    {result.success ? (
                      <CheckCircleIcon fontSize="small" className="mt-0.5 text-success" />
                    ) : (
                      <ErrorOutlineIcon fontSize="small" className="mt-0.5 text-danger" />
                    )}
                    <span>
                      <span className="block text-text">{getPlatformName(result.platform)}</span>
                      <span className="block text-xs text-text-muted">
                        {result.success ? result.url || 'Published' : result.error}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div>
              <p className="mb-4 text-sm text-text">
                {categoryId ? (
                  <>
                    This joins the category&rsquo;s queue and publishes to{' '}
                    {selectedAccounts.length} {selectedAccounts.length === 1 ? 'account' : 'accounts'}{' '}
                    at its next scheduled slot, not right away.
                  </>
                ) : (
                  <>
                    This publishes to {selectedAccounts.length}{' '}
                    {selectedAccounts.length === 1 ? 'account' : 'accounts'} in the background.
                    You can keep working — each channel will notify you as soon as it posts.
                  </>
                )}
              </p>
              <ul className="flex flex-col gap-2">
                {socialAccounts
                  .filter((account) => selectedAccounts.includes(account.id))
                  .map((account) => (
                    <li key={account.id} className="flex items-center gap-2">
                      <PlatformIcon
                        platform={account.platform}
                        fontSize="small"
                        sx={{ color: getPlatformColor(account.platform) }}
                      />
                      <span>
                        <span className="block text-text">{account.accountName}</span>
                        <span className="block text-xs text-text-muted">
                          {getPlatformName(account.platform)}
                        </span>
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </Modal>
      </div>

      <StockMediaPicker
        open={stockOpen}
        onClose={() => setStockOpen(false)}
        onPicked={addStockImage}
        onPickedVideo={addStockVideo}
        defaultTab={
          contentType === ContentType.VIDEO || contentType === ContentType.REEL
            ? 'uploads'
            : undefined
        }
        allowImages={
          contentType === ContentType.IMAGE ||
          contentType === ContentType.CAROUSEL ||
          contentType === ContentType.STORY
        }
        allowVideos
        accountType={accountType}
        clientId={effectiveClientId}
        clients={clients}
      />

      <CategoryFormDialog
        open={categoryDialogOpen}
        editing={editingCategory}
        onClose={() => setCategoryDialogOpen(false)}
        onSaved={handleCategorySaved}
      />

      {/* Focused popups for Hashtags, Mentions, Link, First Comment, Title, and AI Write */}
      <Modal
        open={activeOptionModal === 'hashtags'}
        onClose={() => setActiveOptionModal(null)}
        size="md"
        title={
          <span className="flex items-center gap-2">
            <TagIcon fontSize="small" className="text-brand" />
            Hashtags
          </span>
        }
        footer={
          <>
            {hashtags.trim() && (
              <Button variant="ghost" onClick={() => setHashtags('')}>
                Clear
              </Button>
            )}
            <Button variant="primary" onClick={() => setActiveOptionModal(null)}>
              Done
            </Button>
          </>
        }
      >
        {!canUseHashtags ? (
          <div className="rounded-xl border border-dashed border-border bg-surface-sunken p-4">
            <div className="flex items-start gap-3">
              <LockIcon fontSize="small" className="mt-0.5 shrink-0 text-text-muted" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-text">
                  Hashtags aren&apos;t part of your plan
                </p>
                <p className="mt-0.5 text-xs text-text-muted">
                  Save reusable sets of hashtags for topics you post about often.
                </p>
                {canSeeBilling && (
                  <button
                    type="button"
                    onClick={() => router.push('/subscribe')}
                    className="mt-2.5 inline-flex items-center rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-surface transition-opacity hover:opacity-90"
                  >
                    See plans
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {hashtagSets.length > 0 && (
              <div>
                <p className="mb-1.5 text-xs text-text-muted">Saved hashtag sets</p>
                <HashtagSetChips
                  sets={hashtagSets}
                  activeTags={asList(hashtags)}
                  onApply={applyHashtagSet}
                  onRemove={(remove) =>
                    setHashtags(
                      hashtags
                        .split(/[\s,]+/)
                        .filter(Boolean)
                        .filter(
                          (tag) => !remove.includes(tag.replace(/^#+/, '').toLowerCase()),
                        )
                        .join(', '),
                    )
                  }
                  canEdit={can('hashtags', 'update')}
                  canDelete={can('hashtags', 'delete')}
                  onChanged={reloadHashtagSets}
                />
              </div>
            )}

            {knownHashtags.length > 0 && (
              <div>
                <p className="mb-1.5 text-xs text-text-muted">Your hashtags</p>
                <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                  {knownHashtags.map(({ tag, source, count }) => {
                    const active = asList(hashtags).some(
                      (t) => t.replace(/^#+/, '').toLowerCase() === tag.toLowerCase(),
                    );
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => toggleHashtag(tag)}
                        title={source === 'saved' ? 'From a saved set' : `Used in ${count ?? 1} post(s)`}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                          active
                            ? 'border-brand/40 bg-brand/10 text-brand'
                            : 'border-border bg-surface text-text-muted hover:bg-surface-muted hover:text-text',
                        )}
                      >
                        #{tag}
                        {count ? <span className="tabular-nums opacity-60">{count}</span> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <Input
              label="Hashtags (comma separated)"
              autoFocus
              value={hashtags}
              onChange={(e) => setHashtags(e.target.value)}
              onPaste={(e) => pasteTags(e, setHashtags)}
              placeholder="marketing, socialmedia, business"
            />

            <HashtagSetSaver
              tags={asList(hashtags)}
              sets={hashtagSets}
              clientId={accountType === 'agency' && clientId ? clientId : undefined}
              canCreate={canCreateSet}
              onSaved={reloadHashtagSets}
            />
          </div>
        )}
      </Modal>

      <Modal
        open={activeOptionModal === 'mentions'}
        onClose={() => setActiveOptionModal(null)}
        size="sm"
        title={
          <span className="flex items-center gap-2">
            <MentionIcon fontSize="small" className="text-brand" />
            Mentions
          </span>
        }
        footer={
          <>
            {mentions.trim() && (
              <Button variant="ghost" onClick={() => setMentions('')}>
                Clear
              </Button>
            )}
            <Button variant="primary" onClick={() => setActiveOptionModal(null)}>
              Done
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Input
            label="Mentions (comma separated)"
            autoFocus
            value={mentions}
            onChange={(e) => setMentions(e.target.value)}
            placeholder="@username1, @username2"
          />
          {(() => {
            const used = new Set(
              asList(mentions).map((item) => item.replace(/^[#@]+/, '').toLowerCase()),
            );
            const suggestions = recentMentions.filter((item) => !used.has(item.mention));
            if (suggestions.length === 0) return null;
            return (
              <div>
                <p className="mb-1.5 text-xs text-text-muted">Mentioned before</p>
                <div className="flex flex-wrap gap-1.5">
                  {suggestions.map((item) => (
                    <button
                      key={item.mention}
                      type="button"
                      title={`Used in ${item.uses} post${item.uses === 1 ? '' : 's'}`}
                      onClick={() =>
                        setMentions((current) =>
                          [...asList(current), `@${item.mention}`].join(', '),
                        )
                      }
                      className="rounded-full border border-border px-2.5 py-0.5 text-xs text-text transition-colors hover:bg-surface-muted"
                    >
                      @{item.mention}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      </Modal>

      <Modal
        open={activeOptionModal === 'media'}
        onClose={() => setActiveOptionModal(null)}
        size="sm"
        title={
          <span className="flex items-center gap-2">
            <AddMediaIcon fontSize="small" className="text-brand" />
            Add {mediaSpec?.label.toLowerCase() ?? 'media'}
          </span>
        }
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <label
            className={cn(
              'flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-border bg-surface-muted/30 px-4 py-6 text-center transition-colors hover:border-brand hover:bg-brand/5',
              uploading && 'pointer-events-none opacity-50',
            )}
          >
            <CloudUploadIcon className="text-brand" />
            <span className="text-sm font-medium text-text">
              {uploading ? 'Uploading…' : 'From device'}
            </span>
            <span className="text-xs text-text-muted">Pick files from your computer</span>
            <input
              type="file"
              hidden
              accept={mediaSpec?.accept}
              multiple={mediaSpec?.multiple}
              onChange={async (e) => {
                await handleMediaUpload(e);
                setActiveOptionModal(null);
              }}
            />
          </label>
          <button
            type="button"
            onClick={() => {
              setActiveOptionModal(null);
              setStockOpen(true);
            }}
            className="flex flex-col items-center gap-2 rounded-xl border border-border bg-surface-muted/30 px-4 py-6 text-center transition-colors hover:border-brand hover:bg-brand/5"
          >
            <PhotoLibraryIcon className="text-brand" />
            <span className="text-sm font-medium text-text">
              {contentType === ContentType.VIDEO || contentType === ContentType.REEL
                ? 'Uploaded videos'
                : 'Stock & library'}
            </span>
            <span className="text-xs text-text-muted">Free stock or your past uploads</span>
          </button>
        </div>
      </Modal>

      <Modal
        open={activeOptionModal === 'emoji'}
        onClose={() => setActiveOptionModal(null)}
        size="sm"
        title={
          <span className="flex items-center gap-2">
            <EmojiIcon fontSize="small" className="text-brand" />
            Emoji
          </span>
        }
      >
        <div className="space-y-3">
          {EMOJI_GROUPS.map((group) => (
            <div key={group.label}>
              <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-text-subtle">
                {group.label}
              </p>
              <div className="grid grid-cols-8 gap-1">
                {group.emojis.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={`Insert ${emoji}`}
                    onClick={() => {
                      const at = captionCaret.current ?? content.length;
                      setContent((prev) => prev.slice(0, at) + emoji + prev.slice(at));
                      captionCaret.current = at + emoji.length;
                    }}
                    className="flex h-9 items-center justify-center rounded-lg text-xl transition-colors hover:bg-surface-muted"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Modal>

      <Modal
        open={activeOptionModal === 'link'}
        onClose={() => setActiveOptionModal(null)}
        size="sm"
        title={
          <span className="flex items-center gap-2">
            <LinkIcon fontSize="small" className="text-brand" />
            Link URL
          </span>
        }
        footer={
          <>
            {linkUrl.trim() && (
              <Button variant="ghost" onClick={() => setLinkUrl('')}>
                Clear
              </Button>
            )}
            <Button variant="primary" onClick={() => setActiveOptionModal(null)}>
              Done
            </Button>
          </>
        }
      >
        <Input
          label="Destination URL"
          autoFocus
          value={linkUrl}
          onChange={(e) => setLinkUrl(e.target.value)}
          placeholder="https://…"
          hint="Attached natively on Facebook/Pinterest/Google Business, or appended cleanly on other channels."
        />
      </Modal>

      <Modal
        open={activeOptionModal === 'firstComment'}
        onClose={() => setActiveOptionModal(null)}
        size="sm"
        title={
          <span className="flex items-center gap-2">
            <FirstCommentIcon fontSize="small" className="text-brand" />
            First comment
          </span>
        }
        footer={
          <>
            {firstComment.trim() && (
              <Button variant="ghost" onClick={() => setFirstComment('')}>
                Clear
              </Button>
            )}
            <Button variant="primary" onClick={() => setActiveOptionModal(null)}>
              Done
            </Button>
          </>
        }
      >
        <Textarea
          label="First comment"
          autoFocus
          rows={3}
          value={firstComment}
          onChange={(e) => setFirstComment(e.target.value)}
          placeholder="Read the full piece here: https://…"
          hint="Posted automatically right after publishing on Facebook, Instagram, and LinkedIn."
        />
      </Modal>

      <Modal
        open={activeOptionModal === 'title'}
        onClose={() => setActiveOptionModal(null)}
        size="sm"
        title={
          <span className="flex items-center gap-2">
            <TitleIcon fontSize="small" className="text-brand" />
            Post title
          </span>
        }
        footer={
          <>
            {title.trim() && (
              <Button variant="ghost" onClick={() => setTitle('')}>
                Clear
              </Button>
            )}
            <Button variant="primary" onClick={() => setActiveOptionModal(null)}>
              Done
            </Button>
          </>
        }
      >
        <Input
          label="Title"
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Optional title for this post"
        />
      </Modal>

      <Modal
        open={activeOptionModal === 'ai'}
        onClose={() => !aiGenerating && setActiveOptionModal(null)}
        size="md"
        title={
          <span className="flex items-center gap-2">
            <SparkleIcon fontSize="small" className="text-brand" />
            AI Write
          </span>
        }
        footer={
          <>
            <Button onClick={() => setActiveOptionModal(null)} disabled={aiGenerating}>
              Cancel
            </Button>
            <Button
              variant="primary"
              icon={<SparkleIcon fontSize="small" />}
              loading={aiGeneratingMode === 'generate'}
              disabled={aiGenerating}
              onClick={() => handleGenerateWithAi('generate')}
            >
              {aiGeneratingMode === 'generate'
                ? 'Generating…'
                : `Generate (${aiCredits?.costs?.compose ?? 1} AI credit)`}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-text-muted">
              Caption style
            </p>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['auto', 'Auto (match brand)'],
                  ['storytelling', 'Storytelling'],
                  ['promotional', 'Promotional'],
                  ['educational', 'Educational / Tips'],
                  ['funny', 'Funny / Relatable'],
                  ['engagement', 'Question'],
                  ['announcement', 'Announcement'],
                  ['minimal', 'Short & punchy'],
                ] as const
              ).map(([styleKey, label]) => (
                <button
                  key={styleKey}
                  type="button"
                  onClick={() => setAiCaptionType(styleKey)}
                  className={cn(
                    'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                    aiCaptionType === styleKey
                      ? 'border-brand bg-brand text-white'
                      : 'border-border bg-surface text-text-muted hover:text-text',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <Textarea
            label="Notes or topic (optional)"
            rows={3}
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            placeholder={
              pendingMedia.length > 0
                ? 'Leave empty to write directly from your attached image/video & brand history, or add a hint…'
                : 'What is this post about? (uses your org/client & account history)'
            }
          />

          <div className="flex flex-wrap items-center gap-2">
            {pendingMedia.length > 0 && (
              <Badge tone="info">
                {pendingMedia[0]?.file.type.startsWith('video/')
                  ? 'Reads video frames'
                  : 'Reads attached image'}
              </Badge>
            )}
            <Badge tone="neutral">Org &amp; account history</Badge>
          </div>

          {selectedAccounts.length > 1 && (
            <Checkbox
              checked={aiTailorPerAccount}
              onChange={setAiTailorPerAccount}
              label="Tailor a separate caption for each selected account using its trained voice"
            />
          )}
        </div>
      </Modal>

      <BuyAiCreditsModal
        open={buyAiCreditsOpen}
        onClose={() => setBuyAiCreditsOpen(false)}
        balance={aiCredits}
        onPurchased={(updated) => {
          setAiCredits(updated);
          window.dispatchEvent(new Event('ai-credits-updated'));
        }}
      />

      <AiHistoryPanel
        open={aiHistoryOpen}
        onClose={() => setAiHistoryOpen(false)}
        onUse={handleUseAiHistory}
      />

      <TrainAccountAiModal
        account={trainingAccount}
        onClose={() => setTrainingAccount(null)}
        aiCredits={aiCredits}
        onOpenBuyCredits={() => {
          setTrainingAccount(null);
          setBuyAiCreditsOpen(true);
        }}
        onTrained={(accountId, aiProfile, updatedCredits) => {
          setSocialAccounts((prev) =>
            prev.map((acc) =>
              acc.id === accountId
                ? { ...acc, metadata: { ...(acc.metadata || {}), aiProfile } }
                : acc,
            ),
          );
          if (updatedCredits) {
            setAiCredits(updatedCredits);
            window.dispatchEvent(new Event('ai-credits-updated'));
          }
        }}
      />
    </>
  );
}

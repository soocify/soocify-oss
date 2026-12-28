export interface Post {
  id: string;
  organizationId: string;
  clientId?: string;
  client?: Client;
  createdById: string;
  createdBy?: User;
  title?: string;
  content?: string;
  contentType: ContentType;
  mediaUrls?: string[];
  hashtags?: string[];
  mentions?: string[];
  linkUrl?: string;
  status: PostStatus;
  isTemplate: boolean;
  templateName?: string;
  metadata?: Record<string, any>;
  platforms?: PostPlatform[];
  schedules?: PostSchedule[];
  schedule?: PostSchedule;
  analytics?: PostAnalytics;
  createdAt: string;
  updatedAt: string;
}

export interface Client {
  id: string;
  name: string;
  slug: string;
  companyName?: string;
  logoUrl?: string;
  email?: string;
  phone?: string;
}

export interface PostPlatform {
  id: string;
  postId: string;
  socialAccountId: string;
  socialAccount?: SocialAccount;
  platformSpecificContent?: string;
  characterLimit?: number;
  isEnabled: boolean;
  platformPostId?: string;
  publishedAt?: string;
  publishStatus?: PostStatus;
  errorMessage?: string;
}

export interface PostSchedule {
  id: string;
  postId: string;
  scheduledFor: string;
  timezone: string;
  frequency: ScheduleFrequency;
  frequencyDetails?: Record<string, any>;
  endDate?: string;
  isActive: boolean;
  lastRunAt?: string;
  nextRunAt?: string;
}

export interface SocialAccount {
  id: string;
  organizationId: string;
  platform: PlatformType;
  accountName: string;
  accountId: string;
  profileImageUrl?: string;
  followerCount: number;
  isActive: boolean;
  lastSyncedAt?: string;
  /**
   * Connected, but beyond what the current plan covers. Decided by the server on
   * every request rather than stored, since it changes the moment a plan does.
   */
  isOverPlanLimit?: boolean;
}

export interface PostAnalytics {
  impressions: number;
  reach: number;
  engagement: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
  videoViews?: number;
}

export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  avatarUrl?: string;
}

export enum ContentType {
  TEXT = 'text',
  IMAGE = 'image',
  VIDEO = 'video',
  CAROUSEL = 'carousel',
  STORY = 'story',
  REEL = 'reel',
}

export enum PostStatus {
  DRAFT = 'draft',
  PENDING_APPROVAL = 'pending_approval',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  SCHEDULED = 'scheduled',
  PUBLISHED = 'published',
  PARTIALLY_PUBLISHED = 'partially_published',
  FAILED = 'failed',
  ARCHIVED = 'archived',
}

export enum PlatformType {
  FACEBOOK = 'facebook',
  INSTAGRAM = 'instagram',
  TWITTER = 'twitter',
  TIKTOK = 'tiktok',
  LINKEDIN = 'linkedin',
  YOUTUBE = 'youtube',
  THREADS = 'threads',
  PINTEREST = 'pinterest',
  BLUESKY = 'bluesky',
  MASTODON = 'mastodon',
  GOOGLE_BUSINESS = 'google_business',
  WHATSAPP = 'whatsapp',
  DISCORD = 'discord',
}

export enum ScheduleFrequency {
  ONCE = 'once',
  DAILY = 'daily',
  WEEKLY = 'weekly',
  MONTHLY = 'monthly',
  CUSTOM = 'custom',
}

// DTOs for API requests
export interface CreatePostDto {
  title?: string;
  content: string;
  clientId?: string;
  socialAccountIds?: string[];
  mediaUrls?: string[];
  contentType?: ContentType;
  hashtags?: string[];
  mentions?: string[];
  linkUrl?: string;
}

export interface SchedulePostDto {
  title: string;
  content: string;
  clientId?: string;
  scheduledFor: string;
  platforms: string[];
  mediaUrls?: string[];
  contentType?: string;
  frequency?: ScheduleFrequency;
  frequencyDetails?: Record<string, any>;
  endDate?: string;
  timezone?: string;
}

export interface UpdatePostDto {
  title?: string;
  content?: string;
  scheduledFor?: string;
  platforms?: string[];
  mediaUrls?: string[];
  status?: string;
  frequency?: string;
  frequencyDetails?: Record<string, any>;
  endDate?: string;
  timezone?: string;
}

export interface SubmitForApprovalDto {
  message?: string;
  approverIds?: string[];
}

export interface ApprovePostDto {
  comments?: string;
}

export interface RejectPostDto {
  reason: string;
  comments?: string;
}
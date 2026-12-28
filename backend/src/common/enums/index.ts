export enum UserRole {
  SUPER_ADMIN = 'super_admin',
  ADMIN = 'admin',
  MANAGER = 'manager',
  CONTENT_CREATOR = 'content_creator',
  VIEWER = 'viewer',
  CLIENT = 'client',
}

export enum AccountType {
  COMPANY = 'company',
  AGENCY = 'agency',
  CLIENT = 'client',
  PLATFORM = 'platform',
  CREATOR = 'creator',
}

/**
 * Whether an organization has cleared platform review.
 *
 * Only creator signups start out PENDING: they are free and self-serve, so a
 * human checks them before anything can go out to a real social account.
 * Every other account type is APPROVED on creation.
 */
export enum OrganizationApprovalStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

export enum SubscriptionTier {
  FREE = 'free',
  STARTER = 'starter',
  PROFESSIONAL = 'professional',
  AGENCY = 'agency',
  ENTERPRISE = 'enterprise',
}

export enum PaymentStatus {
  PENDING = 'pending',
  COMPLETED = 'completed',
  ACTIVE = 'active',
  FAILED = 'failed',
  REFUNDED = 'refunded',
  CANCELLED = 'cancelled',
  PAST_DUE = 'past_due',
  EXPIRED = 'expired',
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
  FAILED = 'failed',
  PARTIALLY_PUBLISHED = 'partially_published',
  ARCHIVED = 'archived',
}

export enum PublishStatus {
  PENDING = 'pending',
  PUBLISHING = 'publishing',
  PUBLISHED = 'published',
  FAILED = 'failed',
}

export enum PlatformType {
  FACEBOOK = 'facebook',
  INSTAGRAM = 'instagram',
  TWITTER = 'twitter',
  TIKTOK = 'tiktok',
  LINKEDIN = 'linkedin',
  YOUTUBE = 'youtube',
  THREADS = 'threads',
  BLUESKY = 'bluesky',
  MASTODON = 'mastodon',
  PINTEREST = 'pinterest',
  GOOGLE_BUSINESS = 'google_business',
  WHATSAPP = 'whatsapp',
  DISCORD = 'discord',
  /**
   * A mailbox connected over IMAP/SMTP. Inbox only: it lives in inbox_email_accounts,
   * never in social_accounts, so it has no adapter and cannot be posted to.
   */
  EMAIL = 'email',
}

export enum ApprovalStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  REVISION_REQUESTED = 'revision_requested',
}

export enum NotificationType {
  EMAIL = 'email',
  IN_APP = 'in_app',
  PUSH = 'push',
  SMS = 'sms',
}

export enum NotificationCategory {
  POST_SCHEDULED = 'post_scheduled',
  POST_PUBLISHED = 'post_published',
  APPROVAL_REQUEST = 'approval_request',
  APPROVAL_RESPONSE = 'approval_response',
  PAYMENT = 'payment',
  SYSTEM = 'system',
}

export enum ScheduleFrequency {
  ONCE = 'once',
  DAILY = 'daily',
  WEEKLY = 'weekly',
  MONTHLY = 'monthly',
  CUSTOM = 'custom',
}

export enum BillingCycle {
  MONTHLY = 'monthly',
  QUARTERLY = 'quarterly',
  YEARLY = 'yearly',
}
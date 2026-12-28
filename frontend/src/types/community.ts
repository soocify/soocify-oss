/**
 * The community feed's shapes.
 *
 * Mirrors what `backend/src/modules/community` returns. The service presents
 * rows rather than handing back raw entities, so these match its `present()`
 * output, not the database columns.
 */

export type CommunityVisibility = 'public' | 'followers' | 'private';

export interface CommunityMedia {
  url: string;
  type: 'image' | 'video';
  /** Still frame for a video, so a feed renders without loading the video. */
  thumbnailUrl?: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
}

export interface CommunityAuthor {
  organizationId: string;
  name?: string | null;
  slug?: string | null;
  logoUrl?: string | null;
  /** Which person in that workspace wrote it. */
  userName?: string | null;
}

export interface CommunityPost {
  id: string;
  body: string | null;
  media: CommunityMedia[];
  musicId: string | null;
  hashtags: string[];
  visibility: CommunityVisibility;
  isAiGenerated: boolean;
  /** Set when this was recreated from another post, which it then credits. */
  remixOfPostId: string | null;
  editRecipe: Record<string, unknown> | null;
  counts: { likes: number; comments: number; shares: number; remixes: number };
  author: CommunityAuthor;
  createdAt: string;
  // Per-viewer facts the server adds; absent on a bare entity.
  likedByViewer?: boolean;
  followingAuthor?: boolean;
  authorIsListedCreator?: boolean;
  isOwn?: boolean;
}

export interface CommunityComment {
  id: string;
  postId: string;
  parentCommentId: string | null;
  body: string;
  replyCount: number;
  likeCount: number;
  author: CommunityAuthor;
  isOwn: boolean;
  createdAt: string;
}

/**
 * Keyset pagination.
 *
 * `nextCursor` is the oldest row's timestamp, not an offset: a feed gains rows
 * at the top while somebody reads it, and an offset would repeat what they have
 * already seen.
 */
export interface CommunityPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface CommunityProfile {
  organization: {
    id: string;
    name: string;
    slug: string | null;
    logoUrl: string | null;
  };
  counts: { followers: number; following: number; posts: number };
  /** Present when this workspace has a marketplace creator profile. */
  creator: {
    isListed: boolean;
    headline: string | null;
    niches: string[];
    baseRate: string | null;
    currency: string;
  } | null;
  isSelf: boolean;
  followingAuthor: boolean;
  posts: CommunityPage<CommunityPost>;
}

export type ReportSubject = 'post' | 'comment' | 'organization';

export type ReportReason =
  | 'spam'
  | 'harassment'
  | 'hate'
  | 'nudity'
  | 'violence'
  | 'intellectual_property'
  | 'misinformation'
  | 'other';

/** What the reasons are called on screen. */
export const REPORT_REASONS: Array<{ value: ReportReason; label: string }> = [
  { value: 'spam', label: 'Spam or misleading' },
  { value: 'harassment', label: 'Harassment or bullying' },
  { value: 'hate', label: 'Hate speech' },
  { value: 'nudity', label: 'Nudity or sexual content' },
  { value: 'violence', label: 'Violence' },
  { value: 'intellectual_property', label: "Someone else's work or music" },
  { value: 'misinformation', label: 'False information' },
  { value: 'other', label: 'Something else' },
];

export type ReportStatus = 'open' | 'upheld' | 'dismissed';

/** One grouped row in the moderation queue: everything filed against one item. */
export interface ModerationItem {
  subjectType: ReportSubject;
  subjectId: string;
  reportCount: number;
  reasons: ReportReason[];
  firstReportedAt: string;
  reportIds: string[];
  subject:
    | {
        body?: string | null;
        media?: CommunityMedia[];
        state?: string;
        postId?: string;
        authorOrganizationId?: string;
        authorName?: string | null;
        name?: string;
      }
    | null;
}

'use client';

import React from 'react';
import {
  Facebook as FacebookIcon,
  Instagram as InstagramIcon,
  Twitter as TwitterIcon,
  LinkedIn as LinkedInIcon,
  YouTube as YouTubeIcon,
  VideoLibrary as TikTokIcon,
  MoreVert as MoreVertIcon,
  ThumbUpOutlined,
  ChatBubbleOutline,
  ShareOutlined,
  FavoriteBorder,
  BookmarkBorder,
  SendOutlined,
  Repeat as RetweetIcon,
  BarChart as AnalyticsIcon,
  PushPin as PinIcon,
  Storefront as StorefrontIcon,
  Visibility as VisibilityIcon,
} from '@/components/icons';
import { IconButton } from '@/components/ui';
import { PlatformIcon, getPlatform } from '@/config/platforms';
import { PlatformType } from '@/types/post';

interface PreviewProps {
  content: string;
  mediaUrl?: string;
  accountName?: string;
  accountHandle?: string;
}

/**
 * The shell every preview sits in: a card the width a feed post actually is.
 *
 * These are mock-ups of somebody else's interface, so the colours inside them are
 * the platforms' own rather than Soocify's tokens — the point is to look like the
 * place the post is going.
 */
const CARD = 'mb-4 max-w-[500px] overflow-hidden rounded-xl border border-border bg-surface shadow-md';

/** Hides an image the platform CDN would not serve, rather than showing it broken. */
const hideOnError = (event: React.SyntheticEvent<HTMLImageElement>) => {
  event.currentTarget.style.display = 'none';
};

/** Whether the media being previewed is a video, without threading a prop through every card. */
const PreviewVideoContext = React.createContext(false);

/**
 * The picture or video in a preview.
 *
 * An <img> given a video file shows nothing, which is why previews of a video post were
 * empty. A video is drawn muted, paused on its first frame, with controls to play it.
 */
function PreviewMedia({
  src,
  alt = '',
  onError,
  onRatio,
  className,
  style,
}: {
  src: string;
  alt?: string;
  onError?: React.ReactEventHandler<HTMLElement>;
  /** Called once the shape is known, width over height. */
  onRatio?: (ratio: number) => void;
  className?: string;
  style?: React.CSSProperties;
}) {
  const isVideo = React.useContext(PreviewVideoContext);

  if (isVideo) {
    return (
      <video
        src={`${src}#t=0.1`}
        muted
        playsInline
        controls
        preload="metadata"
        onError={onError}
        onLoadedMetadata={(event) => {
          const { videoWidth, videoHeight } = event.currentTarget;
          if (videoWidth && videoHeight) onRatio?.(videoWidth / videoHeight);
        }}
        className={className}
        style={style}
      />
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      onError={onError}
      onLoad={(event) => {
        const { naturalWidth, naturalHeight } = event.currentTarget;
        if (naturalWidth && naturalHeight) onRatio?.(naturalWidth / naturalHeight);
      }}
      className={className}
      style={style}
    />
  );
}

// Facebook Preview
export const FacebookPreview: React.FC<PreviewProps> = ({
  content,
  mediaUrl,
  accountName = 'Your Page',
  accountHandle = 'yourpage',
}) => (
  <div className={CARD}>
    <div className="p-4">
      <div className="mb-4 flex items-center gap-3">
        <span
          className="grid size-10 shrink-0 place-items-center rounded-full text-white"
          style={{ background: '#1877F2' }}
        >
          <FacebookIcon fontSize="small" />
        </span>
        <div className="flex-1">
          <p className="text-sm font-bold text-text">{accountName}</p>
          <p className="text-xs text-text-muted">Just now · 🌐</p>
        </div>
        <IconButton label="Post options">
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </div>

      <p className={`whitespace-pre-wrap text-sm leading-relaxed text-text ${mediaUrl ? 'mb-4' : 'mb-2'}`}>
        {content || 'Your content will appear here...'}
      </p>

      {mediaUrl && (
        <PreviewMedia
          src={mediaUrl}
          alt=""
          onError={hideOnError}
          className="-mx-4 max-h-[400px] w-[calc(100%+2rem)] object-cover"
        />
      )}

      <hr className="my-3 border-border" />
      <div className="flex justify-around text-text-muted">
        <span className="flex items-center gap-1 text-xs">
          <ThumbUpOutlined fontSize="small" />
          Like
        </span>
        <span className="flex items-center gap-1 text-xs">
          <ChatBubbleOutline fontSize="small" />
          Comment
        </span>
        <span className="flex items-center gap-1 text-xs">
          <ShareOutlined fontSize="small" />
          Share
        </span>
      </div>
    </div>
  </div>
);

/**
 * Instagram feed photos run from 4:5 (portrait) to 1.91:1 (landscape). The preview
 * shows the photo at its own shape inside that range rather than always square, and
 * says so when the photo is outside it — the publishing API rejects those outright
 * ("aspect ratio not supported"), so this is a failed post, not a cosmetic crop.
 */
const IG_MIN_RATIO = 4 / 5;
const IG_MAX_RATIO = 1.91;

function InstagramImage({ src }: { src: string }) {
  const [ratio, setRatio] = React.useState<number | null>(null);
  const shown = ratio === null ? 1 : Math.min(IG_MAX_RATIO, Math.max(IG_MIN_RATIO, ratio));
  const outside = ratio !== null && (ratio < IG_MIN_RATIO - 0.01 || ratio > IG_MAX_RATIO + 0.01);

  return (
    <>
      <PreviewMedia
        src={src}
        onError={hideOnError}
        onRatio={setRatio}
        className="w-full object-cover"
        style={{ aspectRatio: shown }}
      />
      {outside && (
        <p className="bg-warning-surface px-4 py-2 text-xs text-warning">
          Instagram only accepts photos from 4:5 (tall) to 1.91:1 (wide), so this one
          would fail to publish. Use <strong>Edit image → Crop → 4:5</strong>
          {ratio! > IG_MAX_RATIO ? ' (or 16:9)' : ''} to fix it.
        </p>
      )}
    </>
  );
}

// Instagram Preview
export const InstagramPreview: React.FC<PreviewProps> = ({
  content,
  mediaUrl,
  accountName = 'your_account',
  accountHandle = 'your_account',
}) => (
  <div className={CARD}>
    <div className="flex items-center gap-3 p-4 pb-3">
      <span
        className="grid size-9 shrink-0 place-items-center rounded-full border-2"
        style={{ borderColor: '#E4405F', color: '#E4405F' }}
      >
        <InstagramIcon fontSize="small" />
      </span>
      <p className="flex-1 text-sm font-semibold text-text">{accountHandle}</p>
      <IconButton label="Post options">
        <MoreVertIcon fontSize="small" />
      </IconButton>
    </div>

    {mediaUrl ? (
      <InstagramImage src={mediaUrl} />
    ) : (
      <div className="flex aspect-square w-full items-center justify-center bg-surface-sunken text-xs text-text-muted">
        Image preview
      </div>
    )}

    <div className="p-4">
      <div className="mb-3 flex gap-4 text-text">
        <FavoriteBorder />
        <ChatBubbleOutline />
        <SendOutlined />
        <span className="flex-1" />
        <BookmarkBorder />
      </div>

      <p className="text-sm leading-relaxed text-text">
        <strong>{accountHandle}</strong> {content || 'Your caption will appear here...'}
      </p>
    </div>
  </div>
);

// Twitter/X Preview
export const TwitterPreview: React.FC<PreviewProps> = ({
  content,
  mediaUrl,
  accountName = 'Your Name',
  accountHandle = 'yourhandle',
}) => {
  const charLimit = 280;
  const isOverLimit = content.length > charLimit;

  return (
    <div className={CARD}>
      <div className="flex gap-3 p-4">
        <span
          className="grid size-10 shrink-0 place-items-center rounded-full text-white"
          style={{ background: '#1DA1F2' }}
        >
          <TwitterIcon fontSize="small" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <p className="text-sm font-bold text-text">{accountName}</p>
            <p className="text-xs text-text-muted">@{accountHandle} · now</p>
          </div>

          <p
            className={`mt-1 whitespace-pre-wrap text-sm leading-relaxed ${
              isOverLimit ? 'text-danger' : 'text-text'
            }`}
          >
            {content || 'Your tweet will appear here...'}
          </p>

          {content && (
            <p className={`mt-2 text-xs ${isOverLimit ? 'text-danger' : 'text-text-muted'}`}>
              {content.length}/{charLimit}
            </p>
          )}

          {mediaUrl && (
            <PreviewMedia
              src={mediaUrl}
              alt=""
              onError={hideOnError}
              className="mt-3 max-h-[300px] w-full rounded-xl border border-border object-cover"
            />
          )}

          <div className="mt-4 flex max-w-[400px] justify-between text-text-muted">
            <span className="flex items-center gap-1 text-xs">
              <ChatBubbleOutline fontSize="small" />0
            </span>
            <span className="flex items-center gap-1 text-xs">
              <RetweetIcon fontSize="small" />0
            </span>
            <span className="flex items-center gap-1 text-xs">
              <FavoriteBorder fontSize="small" />0
            </span>
            <span className="flex items-center gap-1 text-xs">
              <AnalyticsIcon fontSize="small" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

// LinkedIn Preview
export const LinkedInPreview: React.FC<PreviewProps> = ({
  content,
  mediaUrl,
  accountName = 'Your Company',
  accountHandle = 'your-company',
}) => (
  <div className={CARD}>
    <div className="p-4 pb-3">
      <div className="mb-4 flex items-center gap-3">
        <span
          className="grid size-12 shrink-0 place-items-center rounded-full text-white"
          style={{ background: '#0A66C2' }}
        >
          <LinkedInIcon />
        </span>
        <div className="flex-1">
          <p className="text-sm font-semibold text-text">{accountName}</p>
          <p className="text-xs text-text-muted">Just now · 🌐</p>
        </div>
        <IconButton label="Post options">
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </div>

      <p className="whitespace-pre-wrap text-sm leading-relaxed text-text">
        {content || 'Your LinkedIn post will appear here...'}
      </p>
    </div>

    {mediaUrl && (
      <PreviewMedia src={mediaUrl} alt="" onError={hideOnError} className="max-h-[400px] w-full object-cover" />
    )}

    <div className="px-4 py-2">
      <hr className="mb-2 border-border" />
      <div className="flex justify-around text-text-muted">
        <span className="flex items-center gap-2 py-2 text-xs font-medium">
          <ThumbUpOutlined fontSize="small" />
          Like
        </span>
        <span className="flex items-center gap-2 py-2 text-xs font-medium">
          <ChatBubbleOutline fontSize="small" />
          Comment
        </span>
        <span className="flex items-center gap-2 py-2 text-xs font-medium">
          <ShareOutlined fontSize="small" />
          Repost
        </span>
        <span className="flex items-center gap-2 py-2 text-xs font-medium">
          <SendOutlined fontSize="small" />
          Send
        </span>
      </div>
    </div>
  </div>
);

// TikTok Preview
export const TikTokPreview: React.FC<PreviewProps> = ({
  content,
  mediaUrl,
  accountName = '@youraccount',
  accountHandle = 'youraccount',
}) => (
  <div className={`${CARD} bg-black`}>
    {mediaUrl ? (
      <PreviewMedia src={mediaUrl} alt="" onError={hideOnError} className="aspect-[9/16] w-full object-cover" />
    ) : (
      <div className="flex aspect-[9/16] w-full items-center justify-center bg-[#1a1a1a]">
        <TikTokIcon style={{ fontSize: 60, color: '#666' }} />
      </div>
    )}

    <div className="bg-black/40 p-4 text-white">
      <p className="mb-1 text-sm font-bold">{accountName}</p>
      <p className="whitespace-pre-wrap text-sm leading-relaxed">
        {content || 'Your TikTok caption will appear here...'}
      </p>
    </div>
  </div>
);

// YouTube Preview (Community Post style)
export const YouTubePreview: React.FC<PreviewProps> = ({
  content,
  mediaUrl,
  accountName = 'Your Channel',
  accountHandle = 'yourchannel',
}) => (
  <div className={CARD}>
    <div className="p-4">
      <div className="mb-4 flex items-center gap-3">
        <span
          className="grid size-10 shrink-0 place-items-center rounded-full text-white"
          style={{ background: '#FF0000' }}
        >
          <YouTubeIcon />
        </span>
        <div className="flex-1">
          <p className="text-sm font-semibold text-text">{accountName}</p>
          <p className="text-xs text-text-muted">Just now</p>
        </div>
        <IconButton label="Post options">
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </div>

      <p className={`whitespace-pre-wrap text-sm leading-relaxed text-text ${mediaUrl ? 'mb-4' : 'mb-2'}`}>
        {content || 'Your YouTube community post will appear here...'}
      </p>

      {mediaUrl && (
        <PreviewMedia
          src={mediaUrl}
          alt=""
          onError={hideOnError}
          className="max-h-[400px] w-full rounded-lg object-cover"
        />
      )}

      <div className="mt-4 flex gap-6 text-text-muted">
        <span className="flex items-center gap-2 text-xs">
          <ThumbUpOutlined fontSize="small" />0
        </span>
        <span className="flex items-center gap-2 text-xs">
          <ChatBubbleOutline fontSize="small" />0
        </span>
      </div>
    </div>
  </div>
);

/**
 * Threads, Bluesky and Mastodon all render the same shape — avatar, handle, text, up to
 * a few attachments — and differ only in branding and character budget, so one preview
 * is parameterised by channel rather than copied three times.
 */
const MicroblogPreview: React.FC<PreviewProps & { platform: PlatformType }> = ({
  content,
  mediaUrl,
  accountName,
  accountHandle,
  platform,
}) => {
  const meta = getPlatform(platform);
  const charLimit = meta?.maxTextLength ?? 500;
  const isOverLimit = content.length > charLimit;
  const handle = accountHandle || 'yourhandle';

  return (
    <div className={CARD}>
      <div className="flex gap-3 p-4">
        <span
          className="grid size-10 shrink-0 place-items-center rounded-full text-white"
          style={{ background: meta?.color }}
        >
          <PlatformIcon platform={platform} fontSize="small" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <p className="text-sm font-bold text-text">{accountName || meta?.name}</p>
            {/* Mastodon handles already carry their instance: @user@example.social */}
            <p className="text-xs text-text-muted">@{handle} · now</p>
          </div>

          <p
            className={`mt-1 whitespace-pre-wrap text-sm leading-relaxed ${
              isOverLimit ? 'text-danger' : 'text-text'
            }`}
          >
            {content || `Your ${meta?.name} post will appear here...`}
          </p>

          {content && (
            <p className={`mt-2 text-xs ${isOverLimit ? 'text-danger' : 'text-text-muted'}`}>
              {content.length}/{charLimit}
            </p>
          )}

          {mediaUrl && (
            <PreviewMedia
              src={mediaUrl}
              alt=""
              onError={hideOnError}
              className="mt-3 max-h-[300px] w-full rounded-xl border border-border object-cover"
            />
          )}

          <div className="mt-4 flex gap-6 text-text-muted">
            <span className="flex items-center gap-1 text-xs">
              <ChatBubbleOutline fontSize="small" />0
            </span>
            <span className="flex items-center gap-1 text-xs">
              <RetweetIcon fontSize="small" />0
            </span>
            <span className="flex items-center gap-1 text-xs">
              <FavoriteBorder fontSize="small" />0
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

export const ThreadsPreview: React.FC<PreviewProps> = props => (
  <MicroblogPreview {...props} platform={PlatformType.THREADS} />
);

export const BlueskyPreview: React.FC<PreviewProps> = props => (
  <MicroblogPreview {...props} platform={PlatformType.BLUESKY} />
);

export const MastodonPreview: React.FC<PreviewProps> = props => (
  <MicroblogPreview {...props} platform={PlatformType.MASTODON} />
);

/** Pinterest is image-first: the Pin is the image, and the text is its description. */
export const PinterestPreview: React.FC<PreviewProps> = ({
  content,
  mediaUrl,
  accountName = 'Your Board',
}) => {
  const [title, ...rest] = content.split('\n');

  return (
    <div className="mb-4 max-w-[320px] overflow-hidden rounded-3xl border border-border bg-surface shadow-md">
      {mediaUrl ? (
        <PreviewMedia
          src={mediaUrl}
          alt=""
          onError={hideOnError}
          className="block max-h-[420px] w-full object-cover"
        />
      ) : (
        <div className="flex h-[220px] flex-col items-center justify-center gap-2 bg-surface-sunken text-text-muted">
          <PinIcon />
          <span className="text-xs">A Pin needs an image</span>
        </div>
      )}
      <div className="p-4">
        <p className="mb-1 text-sm font-bold text-text">{title || 'Your Pin title'}</p>
        {rest.length > 0 && (
          <p className="whitespace-pre-wrap text-sm text-text-muted">{rest.join('\n')}</p>
        )}
        <div className="mt-4 flex items-center gap-2">
          <span
            className="grid size-6 place-items-center rounded-full text-white"
            style={{ background: '#E60023' }}
          >
            <PlatformIcon platform={PlatformType.PINTEREST} sx={{ fontSize: 14 }} />
          </span>
          <span className="text-xs text-text-muted">{accountName}</span>
        </div>
      </div>
    </div>
  );
};

/**
 * Google Business Profile posts show up beside the listing in Search and Maps, and
 * disappear after seven days unless they are an event or an offer.
 */
export const GoogleBusinessPreview: React.FC<PreviewProps> = ({
  content,
  mediaUrl,
  accountName = 'Your Business',
}) => {
  const charLimit = 1500;
  const isOverLimit = content.length > charLimit;

  return (
    <div className="mb-4 max-w-[420px] overflow-hidden rounded-xl border border-border bg-surface shadow-md">
      {mediaUrl && (
        <PreviewMedia
          src={mediaUrl}
          alt=""
          onError={hideOnError}
          className="block max-h-[220px] w-full object-cover"
        />
      )}
      <div className="p-4">
        <div className="mb-3 flex items-center gap-3">
          <span
            className="grid size-9 shrink-0 place-items-center rounded-full text-white"
            style={{ background: '#4285F4' }}
          >
            <StorefrontIcon fontSize="small" />
          </span>
          <div>
            <p className="text-sm font-bold text-text">{accountName}</p>
            <p className="text-xs text-text-muted">Update · just now</p>
          </div>
        </div>

        <p
          className={`whitespace-pre-wrap text-sm leading-relaxed ${
            isOverLimit ? 'text-danger' : 'text-text'
          }`}
        >
          {content || 'Your Business Profile update will appear here...'}
        </p>

        {content && (
          <p className={`mt-2 text-xs ${isOverLimit ? 'text-danger' : 'text-text-muted'}`}>
            {content.length}/{charLimit}
          </p>
        )}

        <hr className="my-3 border-border" />
        <p className="flex items-center gap-1 text-xs text-text-muted">
          <VisibilityIcon fontSize="small" />
          Visible in Search and Maps for 7 days
        </p>
      </div>
    </div>
  );
};

// Main component that renders the appropriate preview
interface SocialMediaPreviewProps {
  platform: string;
  content: string;
  mediaUrl?: string;
  /** The media is a video, so it is drawn as one rather than as a broken picture. */
  mediaIsVideo?: boolean;
  accountName?: string;
  accountHandle?: string;
}

export const SocialMediaPreview: React.FC<SocialMediaPreviewProps> = ({
  platform,
  content,
  mediaUrl,
  mediaIsVideo,
  accountName,
  accountHandle,
}) => {
  const props = { content, mediaUrl, accountName, accountHandle };

  return (
    <PreviewVideoContext.Provider value={Boolean(mediaIsVideo)}>
      {renderPreview(platform, props)}
    </PreviewVideoContext.Provider>
  );
};

function renderPreview(platform: string, props: PreviewProps) {
  switch (platform.toLowerCase()) {
    case 'facebook':
      return <FacebookPreview {...props} />;
    case 'instagram':
      return <InstagramPreview {...props} />;
    case 'twitter':
      return <TwitterPreview {...props} />;
    case 'linkedin':
      return <LinkedInPreview {...props} />;
    case 'tiktok':
      return <TikTokPreview {...props} />;
    case 'youtube':
      return <YouTubePreview {...props} />;
    case 'threads':
      return <ThreadsPreview {...props} />;
    case 'bluesky':
      return <BlueskyPreview {...props} />;
    case 'mastodon':
      return <MastodonPreview {...props} />;
    case 'pinterest':
      return <PinterestPreview {...props} />;
    case 'google_business':
      return <GoogleBusinessPreview {...props} />;
    default:
      return (
        <div className={CARD}>
          <p className="p-4 text-text-muted">Preview not available for {platform}</p>
        </div>
      );
  }
}

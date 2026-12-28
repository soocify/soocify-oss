'use client';

import React, { useEffect, useState } from 'react';
import { Alert, Badge, Card, CardBody, EmptyState, Loading, Modal, Tooltip } from '@/components/ui';
import {
  Close as CloseIcon,
  ChatBubbleOutline,
  FavoriteBorder,
  OpenInNew as OpenInNewIcon,
  PlayCircleOutline,
  ShareOutlined,
  VisibilityOutlined,
} from '@/components/icons';
import api from '@/services/api';
import { PlatformIcon, getPlatformColor, getPlatformName } from '@/config/platforms';

interface CompetitorPost {
  id: string;
  url: string | null;
  content: string | null;
  contentType: string | null;
  publishedAt: string;
  likes: number;
  comments: number;
  shares: number;
  views: number | null;
  engagement: number;
  engagementRate: number | null;
  mediaUrls?: string[];
}

interface Props {
  competitorId: string | null;
  days: number;
  onClose: () => void;
}

export default function CompetitorPostsDialog({ competitorId, days, onClose }: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [competitor, setCompetitor] = useState<any>(null);
  const [posts, setPosts] = useState<CompetitorPost[]>([]);

  useEffect(() => {
    if (!competitorId) return;

    (async () => {
      setLoading(true);
      setError(null);

      try {
        const response = await api.getCompetitorPosts(competitorId, days);
        setCompetitor(response.data?.competitor || null);
        setPosts(response.data?.posts || []);
      } catch (err: any) {
        setError(err?.response?.data?.message || 'Could not load posts');
      } finally {
        setLoading(false);
      }
    })();
  }, [competitorId, days]);

  const isVideo = (post: CompetitorPost) =>
    post.contentType === 'video' ||
    (post.mediaUrls || []).some((url) => /\.(mp4|mov|m4v|webm)(\?|$)/i.test(url));

  return (
    <Modal
      open={!!competitorId}
      onClose={onClose}
      size="lg"
      title={
        <span className="flex items-center gap-2">
          {competitor && (
            <PlatformIcon
              platform={competitor.platform}
              sx={{ color: getPlatformColor(competitor.platform) }}
            />
          )}
          {competitor?.displayName || competitor?.handle || 'Posts'}
        </span>
      }
      description={
        competitor
          ? `@${competitor.handle} · ${
              competitor.followers?.toLocaleString() ?? '—'
            } followers · ${getPlatformName(competitor.platform)}`
          : undefined
      }
    >
      {loading ? (
        <Loading label="Loading posts…" />
      ) : error ? (
        <Alert tone="danger">{error}</Alert>
      ) : posts.length === 0 ? (
        <EmptyState
          title={`No posts captured in the last ${days} days`}
          description="Some platforms return a profile without its posts to signed-out requests. The follower counts above are still accurate."
        />
      ) : (
        <div className="flex flex-col gap-4">
          {posts.map((post) => {
            const media = (post.mediaUrls || [])[0];
            const video = isVideo(post);

            return (
              <Card key={post.id}>
                <CardBody className="flex gap-4">
                  {media ? (
                    <div className="relative size-[120px] shrink-0 overflow-hidden rounded-lg bg-surface-sunken">
                      {/* Platform CDN links expire and often refuse hotlinking, so a
                          broken image is expected rather than exceptional — it collapses
                          to the placeholder behind it instead of showing a broken icon. */}
                      <img
                        src={media}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="size-full object-cover"
                        onError={(e: any) => {
                          e.currentTarget.style.display = 'none';
                        }}
                      />
                      {video && (
                        <PlayCircleOutline
                          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-white"
                          style={{ fontSize: 40, filter: 'drop-shadow(0 1px 3px rgba(0,0,0,0.6))' }}
                        />
                      )}
                    </div>
                  ) : (
                    <div className="flex size-[120px] shrink-0 items-center justify-center rounded-lg bg-surface-sunken text-xs text-text-muted">
                      {post.contentType === 'text' ? 'Text' : 'No preview'}
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex flex-wrap items-center gap-2">
                      <span className="text-xs text-text-muted">
                        {new Date(post.publishedAt).toLocaleString([], {
                          day: 'numeric',
                          month: 'short',
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </span>
                      {post.contentType && <Badge>{post.contentType}</Badge>}
                      {post.url && (
                        <a
                          href={post.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-xs text-brand"
                        >
                          <OpenInNewIcon style={{ fontSize: 13 }} />
                          Open
                        </a>
                      )}
                    </div>

                    <p className="mb-3 line-clamp-3 whitespace-pre-wrap text-sm text-text">
                      {post.content || <em>No caption</em>}
                    </p>

                    <div className="flex flex-wrap items-center gap-5 text-text-muted">
                      {post.engagement > 0 && (
                        <>
                          <Metric icon={<FavoriteBorder fontSize="small" />} value={post.likes} />
                          <Metric
                            icon={<ChatBubbleOutline fontSize="small" />}
                            value={post.comments}
                          />
                          <Metric icon={<ShareOutlined fontSize="small" />} value={post.shares} />
                        </>
                      )}
                      {post.views !== null && (
                        <Metric icon={<VisibilityOutlined fontSize="small" />} value={post.views} />
                      )}
                      {/* Zero engagement almost always means the source withheld the
                          counts rather than that nobody interacted, so it is shown as
                          unknown. Stating 0.000% about a real post is worse than
                          admitting we could not read it. */}
                      {post.engagement > 0 && post.engagementRate !== null ? (
                        <Tooltip title="Engagement as a share of followers when this was captured">
                          <Badge tone={post.engagementRate > 1 ? 'success' : 'neutral'}>
                            {post.engagementRate.toFixed(3)}%
                          </Badge>
                        </Tooltip>
                      ) : (
                        <Tooltip title="This platform did not report engagement for the post to a signed-out request">
                          <Badge>engagement not reported</Badge>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                </CardBody>
              </Card>
            );
          })}
        </div>
      )}
    </Modal>
  );
}

function Metric({ icon, value }: { icon: React.ReactNode; value: number }) {
  return (
    <span className="flex items-center gap-1 text-xs">
      {icon}
      {value.toLocaleString()}
    </span>
  );
}

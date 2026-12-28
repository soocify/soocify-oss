import { ContentType } from '../../../common/enums';

export class PostAnalyticsResponse {
  id: string;
  title: string;
  content: string;
  contentType: ContentType;
  mediaUrls: string[];
  createdAt: Date;
  client: {
    id: string;
    name: string;
    companyName: string;
  } | null;
  platforms: Array<{
    id: string;
    socialAccountId: string;
    platform: string;
    accountName: string;
    platformPostId: string;
    publishedAt: Date;
    publishStatus: string;
    analytics: {
      impressions: number;
      reach: number;
      engagement: number;
      likes: number;
      comments: number;
      shares: number;
      saves: number;
      clicks: number;
      videoViews?: number;
    };
  }>;
  analytics: {
    impressions: number;
    reach: number;
    engagement: number;
    likes: number;
    comments: number;
    shares: number;
    saves: number;
    clicks: number;
    videoViews?: number;
  };
}

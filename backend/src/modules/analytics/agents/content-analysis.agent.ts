import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between } from 'typeorm';
import { PostPlatform } from '../../posts/entities/post-platform.entity';
import { Post } from '../../posts/entities/post.entity';
import { ContentInsight } from '../../../common/interfaces/platform.interface';
import { PlatformType, PublishStatus } from '../../../common/enums';

/**
 * Content Analysis Agent
 * Analyzes historical post performance to provide insights and recommendations
 */
@Injectable()
export class ContentAnalysisAgent {
  private readonly logger = new Logger(ContentAnalysisAgent.name);

  constructor(
    @InjectRepository(PostPlatform)
    private postPlatformRepository: Repository<PostPlatform>,
    @InjectRepository(Post)
    private postRepository: Repository<Post>,
  ) {}

  /**
   * Generate all insights for an organization
   */
  async generateInsights(
    organizationId: string,
    days = 90,
  ): Promise<ContentInsight[]> {
    this.logger.log(`Generating content insights for organization ${organizationId}`);

    const insights: ContentInsight[] = [];

    // Run all analysis in parallel
    const [
      bestTimesInsight,
      contentTypeInsight,
      hashtagInsight,
      audienceGrowthInsight,
      engagementPatternsInsight,
    ] = await Promise.all([
      this.analyzeBestPostingTimes(organizationId, days),
      this.analyzeContentPerformance(organizationId, days),
      this.analyzeHashtagEffectiveness(organizationId, days),
      this.analyzeAudienceGrowth(organizationId, days),
      this.analyzeEngagementPatterns(organizationId, days),
    ]);

    if (bestTimesInsight) insights.push(bestTimesInsight);
    if (contentTypeInsight) insights.push(contentTypeInsight);
    if (hashtagInsight) insights.push(hashtagInsight);
    if (audienceGrowthInsight) insights.push(audienceGrowthInsight);
    if (engagementPatternsInsight) insights.push(engagementPatternsInsight);

    this.logger.log(`Generated ${insights.length} insights`);

    return insights;
  }

  /**
   * Analyze best posting times by day of week and hour
   */
  async analyzeBestPostingTimes(
    organizationId: string,
    days: number,
  ): Promise<ContentInsight | null> {
    try {
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - days);

      const posts = await this.postPlatformRepository.find({
        where: {
          publishStatus: PublishStatus.PUBLISHED as any,
          publishedAt: Between(startDate, new Date()) as any,
        },
        relations: ['post', 'socialAccount'],
      });

      if (posts.length === 0) {
        return null;
      }

      // Group by day of week and hour
      const timeAnalysis: Record<string, { posts: number; totalEngagement: number }> = {};

      posts.forEach(postPlatform => {
        if (!postPlatform.publishedAt || !postPlatform.analytics) return;

        const date = new Date(postPlatform.publishedAt);
        const dayOfWeek = date.toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase();
        const hour = date.getHours();
        const key = `${dayOfWeek}_${hour}`;

        if (!timeAnalysis[key]) {
          timeAnalysis[key] = { posts: 0, totalEngagement: 0 };
        }

        timeAnalysis[key].posts++;
        timeAnalysis[key].totalEngagement +=
          (postPlatform.analytics.engagement as number) || 0;
      });

      // Calculate average engagement per time slot
      const avgEngagementByTime = Object.entries(timeAnalysis).map(([key, data]) => {
        const [day, hour] = key.split('_');
        return {
          day,
          hour: parseInt(hour),
          avgEngagement: data.totalEngagement / data.posts,
          postCount: data.posts,
        };
      });

      // Sort by average engagement
      avgEngagementByTime.sort((a, b) => b.avgEngagement - a.avgEngagement);

      // Get top 5 times
      const topTimes = avgEngagementByTime.slice(0, 5);

      // Generate recommendations
      const recommendations = topTimes.map(
        time =>
          `Post on ${time.day}s at ${this.formatHour(time.hour)} for ${Math.round(time.avgEngagement)} avg engagement`,
      );

      return {
        type: 'best_time',
        title: 'Best Posting Times',
        description: `Based on ${posts.length} posts over the last ${days} days`,
        data: {
          topTimes,
          allTimes: avgEngagementByTime,
        },
        recommendations,
        confidence: this.calculateConfidence(posts.length, 50),
      };
    } catch (error) {
      this.logger.error(`Failed to analyze posting times: ${error.message}`);
      return null;
    }
  }

  /**
   * Analyze content type performance (text, image, video, carousel)
   */
  async analyzeContentPerformance(
    organizationId: string,
    days: number,
  ): Promise<ContentInsight | null> {
    try {
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - days);

      const posts = await this.postPlatformRepository.find({
        where: {
          publishStatus: PublishStatus.PUBLISHED as any,
          publishedAt: Between(startDate, new Date()) as any,
        },
        relations: ['post', 'socialAccount'],
      });

      if (posts.length === 0) {
        return null;
      }

      // Categorize by content type
      const contentTypes: Record<string, { posts: PostPlatform[]; totalEngagement: number; totalReach: number }> = {
        textOnly: { posts: [], totalEngagement: 0, totalReach: 0 },
        singleImage: { posts: [], totalEngagement: 0, totalReach: 0 },
        multipleImages: { posts: [], totalEngagement: 0, totalReach: 0 },
        video: { posts: [], totalEngagement: 0, totalReach: 0 },
      };

      posts.forEach(postPlatform => {
        if (!postPlatform.analytics) return;

        const post = postPlatform.post;
        const engagement = (postPlatform.analytics.engagement as number) || 0;
        const reach = (postPlatform.analytics.reach as number) || 0;

        let category: keyof typeof contentTypes;

        if (!post.mediaUrls || post.mediaUrls.length === 0) {
          category = 'textOnly';
        } else if (post.mediaUrls.length === 1) {
          category = this.isVideo(post.mediaUrls[0]) ? 'video' : 'singleImage';
        } else {
          category = 'multipleImages';
        }

        contentTypes[category].posts.push(postPlatform);
        contentTypes[category].totalEngagement += engagement;
        contentTypes[category].totalReach += reach;
      });

      // Calculate averages and engagement rates
      const results = Object.entries(contentTypes).map(([type, data]) => ({
        type,
        postCount: data.posts.length,
        avgEngagement: data.posts.length > 0 ? data.totalEngagement / data.posts.length : 0,
        avgReach: data.posts.length > 0 ? data.totalReach / data.posts.length : 0,
        engagementRate:
          data.totalReach > 0 ? (data.totalEngagement / data.totalReach) * 100 : 0,
      }));

      // Sort by engagement rate
      results.sort((a, b) => b.engagementRate - a.engagementRate);

      const recommendations = results
        .filter(r => r.postCount > 0)
        .slice(0, 2)
        .map(
          r =>
            `${this.formatContentType(r.type)} posts have ${r.engagementRate.toFixed(1)}% engagement rate`,
        );

      return {
        type: 'content_type',
        title: 'Content Type Performance',
        description: `Analysis of ${posts.length} posts by content type`,
        data: {
          byType: results,
        },
        recommendations,
        confidence: this.calculateConfidence(posts.length, 30),
      };
    } catch (error) {
      this.logger.error(`Failed to analyze content performance: ${error.message}`);
      return null;
    }
  }

  /**
   * Analyze hashtag effectiveness
   */
  async analyzeHashtagEffectiveness(
    organizationId: string,
    days: number,
  ): Promise<ContentInsight | null> {
    try {
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - days);

      const posts = await this.postPlatformRepository.find({
        where: {
          publishStatus: PublishStatus.PUBLISHED as any,
          publishedAt: Between(startDate, new Date()) as any,
        },
        relations: ['post', 'socialAccount'],
      });

      if (posts.length === 0) {
        return null;
      }

      // Extract and analyze hashtags
      const hashtagStats: Record<
        string,
        { count: number; totalEngagement: number; totalReach: number }
      > = {};

      posts.forEach(postPlatform => {
        if (!postPlatform.analytics || !postPlatform.post) return;

        const content = (postPlatform as any).content || postPlatform.post?.content || '';
        const hashtags = this.extractHashtags(content);
        const engagement = (postPlatform.analytics.engagement as number) || 0;
        const reach = (postPlatform.analytics.reach as number) || 0;

        hashtags.forEach(tag => {
          if (!hashtagStats[tag]) {
            hashtagStats[tag] = { count: 0, totalEngagement: 0, totalReach: 0 };
          }
          hashtagStats[tag].count++;
          hashtagStats[tag].totalEngagement += engagement;
          hashtagStats[tag].totalReach += reach;
        });
      });

      // Calculate averages
      const hashtagPerformance = Object.entries(hashtagStats)
        .map(([tag, stats]) => ({
          hashtag: tag,
          usageCount: stats.count,
          avgEngagement: stats.totalEngagement / stats.count,
          avgReach: stats.totalReach / stats.count,
          engagementRate:
            stats.totalReach > 0 ? (stats.totalEngagement / stats.totalReach) * 100 : 0,
        }))
        .filter(h => h.usageCount >= 3) // Only hashtags used 3+ times
        .sort((a, b) => b.avgEngagement - a.avgEngagement);

      const topHashtags = hashtagPerformance.slice(0, 10);

      const recommendations = topHashtags
        .slice(0, 5)
        .map(h => `Use ${h.hashtag} (${Math.round(h.avgEngagement)} avg engagement)`);

      return {
        type: 'hashtag',
        title: 'Hashtag Effectiveness',
        description: `Analysis of hashtags from ${posts.length} posts`,
        data: {
          topHashtags,
          totalUniqueHashtags: Object.keys(hashtagStats).length,
        },
        recommendations,
        confidence: this.calculateConfidence(topHashtags.length, 10),
      };
    } catch (error) {
      this.logger.error(`Failed to analyze hashtags: ${error.message}`);
      return null;
    }
  }

  /**
   * Analyze audience growth trends
   */
  async analyzeAudienceGrowth(
    organizationId: string,
    days: number,
  ): Promise<ContentInsight | null> {
    try {
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - days);

      const posts = await this.postPlatformRepository.find({
        where: {
          publishStatus: PublishStatus.PUBLISHED,
          publishedAt: Between(startDate, new Date()),
        },
        relations: ['post', 'socialAccount'],
        order: {
          publishedAt: 'ASC',
        },
      });

      if (posts.length < 10) {
        return null; // Need sufficient data
      }

      // Group by week
      const weeklyStats: Record<
        string,
        { reach: number; engagement: number; posts: number }
      > = {};

      posts.forEach(postPlatform => {
        if (!postPlatform.analytics || !postPlatform.publishedAt) return;

        const weekStart = this.getWeekStart(new Date(postPlatform.publishedAt));
        const weekKey = weekStart.toISOString().split('T')[0];

        if (!weeklyStats[weekKey]) {
          weeklyStats[weekKey] = { reach: 0, engagement: 0, posts: 0 };
        }

        weeklyStats[weekKey].reach += (postPlatform.analytics.reach as number) || 0;
        weeklyStats[weekKey].engagement += (postPlatform.analytics.engagement as number) || 0;
        weeklyStats[weekKey].posts++;
      });

      // Calculate week-over-week growth
      const weeks = Object.keys(weeklyStats).sort();
      const growthData = weeks.map((week, index) => {
        const stats = weeklyStats[week];
        const prevWeek = index > 0 ? weeklyStats[weeks[index - 1]] : null;

        return {
          week,
          avgReachPerPost: stats.reach / stats.posts,
          avgEngagementPerPost: stats.engagement / stats.posts,
          reachGrowth: prevWeek
            ? ((stats.reach - prevWeek.reach) / prevWeek.reach) * 100
            : 0,
          engagementGrowth: prevWeek
            ? ((stats.engagement - prevWeek.engagement) / prevWeek.engagement) * 100
            : 0,
        };
      });

      // Calculate overall trend
      const avgReachGrowth =
        growthData.reduce((sum, w) => sum + w.reachGrowth, 0) / growthData.length;
      const avgEngagementGrowth =
        growthData.reduce((sum, w) => sum + w.engagementGrowth, 0) / growthData.length;

      const recommendations = [
        avgReachGrowth > 0
          ? `Your reach is growing by ${avgReachGrowth.toFixed(1)}% weekly on average`
          : `Focus on increasing reach - currently declining ${Math.abs(avgReachGrowth).toFixed(1)}% weekly`,
        avgEngagementGrowth > 0
          ? `Engagement is increasing by ${avgEngagementGrowth.toFixed(1)}% weekly`
          : 'Consider posting more engaging content to boost interaction',
      ];

      return {
        type: 'audience_growth',
        title: 'Audience Growth Trends',
        description: `Week-over-week growth analysis over ${weeks.length} weeks`,
        data: {
          weeklyData: growthData,
          avgReachGrowth,
          avgEngagementGrowth,
        },
        recommendations,
        confidence: this.calculateConfidence(weeks.length, 8),
      };
    } catch (error) {
      this.logger.error(`Failed to analyze audience growth: ${error.message}`);
      return null;
    }
  }

  /**
   * Analyze engagement patterns by platform
   */
  async analyzeEngagementPatterns(
    organizationId: string,
    days: number,
  ): Promise<ContentInsight | null> {
    try {
      const startDate = new Date();
      startDate.setDate(startDate.getDate() - days);

      const posts = await this.postPlatformRepository.find({
        where: {
          publishStatus: PublishStatus.PUBLISHED as any,
          publishedAt: Between(startDate, new Date()) as any,
        },
        relations: ['post', 'socialAccount'],
      });

      if (posts.length === 0) {
        return null;
      }

      // Group by platform
      const platformStats: Record<
        string,
        {
          posts: number;
          totalEngagement: number;
          totalReach: number;
          totalLikes: number;
          totalComments: number;
          totalShares: number;
        }
      > = {};

      posts.forEach(postPlatform => {
        if (!postPlatform.analytics || !postPlatform.socialAccount) return;

        const platform = postPlatform.socialAccount.platform;

        if (!platformStats[platform]) {
          platformStats[platform] = {
            posts: 0,
            totalEngagement: 0,
            totalReach: 0,
            totalLikes: 0,
            totalComments: 0,
            totalShares: 0,
          };
        }

        const stats = platformStats[platform];
        stats.posts++;
        stats.totalEngagement += (postPlatform.analytics.engagement as number) || 0;
        stats.totalReach += (postPlatform.analytics.reach as number) || 0;
        stats.totalLikes += (postPlatform.analytics.likes as number) || 0;
        stats.totalComments += (postPlatform.analytics.comments as number) || 0;
        stats.totalShares += (postPlatform.analytics.shares as number) || 0;
      });

      // Calculate platform performance
      const platformPerformance = Object.entries(platformStats).map(([platform, stats]) => ({
        platform,
        postCount: stats.posts,
        avgEngagement: stats.totalEngagement / stats.posts,
        avgReach: stats.totalReach / stats.posts,
        engagementRate:
          stats.totalReach > 0 ? (stats.totalEngagement / stats.totalReach) * 100 : 0,
        likesPerPost: stats.totalLikes / stats.posts,
        commentsPerPost: stats.totalComments / stats.posts,
        sharesPerPost: stats.totalShares / stats.posts,
      }));

      // Sort by engagement rate
      platformPerformance.sort((a, b) => b.engagementRate - a.engagementRate);

      const recommendations = platformPerformance
        .slice(0, 3)
        .map(
          p =>
            `${p.platform} has ${p.engagementRate.toFixed(1)}% engagement rate with ${Math.round(p.avgReach)} avg reach`,
        );

      return {
        type: 'engagement_pattern',
        title: 'Engagement Patterns by Platform',
        description: `Platform performance analysis across ${posts.length} posts`,
        data: {
          byPlatform: platformPerformance,
        },
        recommendations,
        confidence: this.calculateConfidence(posts.length, 20),
      };
    } catch (error) {
      this.logger.error(`Failed to analyze engagement patterns: ${error.message}`);
      return null;
    }
  }

  /**
   * Helper: Extract hashtags from content
   */
  private extractHashtags(content: string): string[] {
    const hashtagRegex = /#[\w]+/g;
    return content.match(hashtagRegex) || [];
  }

  /**
   * Helper: Check if URL is a video
   */
  private isVideo(url: string): boolean {
    return /\.(mp4|mov|avi|webm)$/i.test(url);
  }

  /**
   * Helper: Format hour for display
   */
  private formatHour(hour: number): string {
    const period = hour >= 12 ? 'PM' : 'AM';
    const displayHour = hour % 12 || 12;
    return `${displayHour}:00 ${period}`;
  }

  /**
   * Helper: Format content type for display
   */
  private formatContentType(type: string): string {
    const formats: Record<string, string> = {
      textOnly: 'Text-only',
      singleImage: 'Single image',
      multipleImages: 'Multiple images',
      video: 'Video',
    };
    return formats[type] || type;
  }

  /**
   * Helper: Get start of week for a date
   */
  private getWeekStart(date: Date): Date {
    const d = new Date(date);
    const day = d.getDay();
    const diff = d.getDate() - day;
    return new Date(d.setDate(diff));
  }

  /**
   * Helper: Calculate confidence score based on sample size
   */
  private calculateConfidence(sampleSize: number, minSamples: number): number {
    if (sampleSize >= minSamples * 2) return 1.0;
    if (sampleSize >= minSamples) return 0.8;
    if (sampleSize >= minSamples * 0.5) return 0.6;
    return 0.4;
  }
}

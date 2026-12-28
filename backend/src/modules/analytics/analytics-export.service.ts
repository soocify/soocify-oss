import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PostPlatform } from '../posts/entities/post-platform.entity';
import { PublishStatus } from '../../common/enums';

/**
 * Analytics as a file.
 *
 * A dashboard answers "how are we doing"; a spreadsheet answers "prove it" — and
 * reporting to a client, or to a finance team, means handing over rows they can
 * check rather than a screenshot of a chart.
 */
@Injectable()
export class AnalyticsExportService {
  constructor(
    @InjectRepository(PostPlatform)
    private readonly postPlatformRepository: Repository<PostPlatform>,
  ) {}

  /** One row per post per platform, which is the grain people actually compare. */
  async exportPosts(
    organizationId: string,
    options: {
      startDate?: Date;
      endDate?: Date;
      clientId?: string;
      socialAccountId?: string;
      platform?: string;
    } = {},
  ): Promise<string> {
    const query = this.postPlatformRepository
      .createQueryBuilder('pp')
      .innerJoinAndSelect('pp.post', 'post')
      .leftJoinAndSelect('pp.socialAccount', 'account')
      .leftJoinAndSelect('post.client', 'client')
      .where('post.organizationId = :organizationId', { organizationId })
      .andWhere('pp.publishStatus = :status', { status: PublishStatus.PUBLISHED })
      .orderBy('pp.publishedAt', 'DESC');

    if (options.startDate) {
      query.andWhere('pp.publishedAt >= :startDate', { startDate: options.startDate });
    }
    if (options.endDate) {
      query.andWhere('pp.publishedAt <= :endDate', { endDate: options.endDate });
    }
    if (options.clientId) {
      query.andWhere('post.clientId = :clientId', { clientId: options.clientId });
    }
    if (options.socialAccountId) {
      query.andWhere('pp.socialAccountId = :socialAccountId', {
        socialAccountId: options.socialAccountId,
      });
    }
    if (options.platform) {
      query.andWhere('account.platform = :platform', {
        platform: options.platform.toLowerCase(),
      });
    }

    const rows = await query.take(5000).getMany();

    const header = [
      'Published at',
      'Platform',
      'Account',
      'Client',
      'Title',
      'Content',
      'URL',
      'Impressions',
      'Likes',
      'Comments',
      'Shares',
      'Clicks',
      'Engagement',
    ];

    const lines = rows.map((row) => {
      const analytics = (row as any).analytics || {};

      return [
        row.publishedAt ? new Date(row.publishedAt).toISOString() : '',
        row.socialAccount?.platform || '',
        row.socialAccount?.accountName || '',
        (row.post as any)?.client?.name || '',
        row.post?.title || '',
        // Newlines inside a cell are legal but make a CSV painful to eyeball.
        (row.post?.content || '').replace(/\s+/g, ' ').slice(0, 500),
        row.publishedUrl || '',
        analytics.impressions ?? '',
        analytics.likes ?? '',
        analytics.comments ?? '',
        analytics.shares ?? '',
        analytics.clicks ?? '',
        analytics.engagement ?? '',
      ];
    });

    return this.toCsv([header, ...lines]);
  }

  /**
   * Quote every field.
   *
   * Cheaper than deciding which fields need it, and immune to the classic
   * spreadsheet bug where a comma inside a caption shifts every later column by
   * one and nobody notices until the numbers are wrong.
   */
  private toCsv(rows: (string | number)[][]): string {
    return rows
      .map((row) =>
        row
          .map((cell) => {
            const value = cell == null ? '' : String(cell);
            return `"${value.replace(/"/g, '""')}"`;
          })
          .join(','),
      )
      .join('\r\n');
  }
}

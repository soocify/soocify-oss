import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Post } from '../entities/post.entity';
import { PostPlatform } from '../entities/post-platform.entity';
import { PostSchedule } from '../entities/post-schedule.entity';
import { SocialAccount } from '../../social-accounts/entities/social-account.entity';
import { PostStatus, PublishStatus, ScheduleFrequency } from '../../../common/enums';
// import * as XLSX from 'xlsx'; // TODO: Install xlsx package
import * as Papa from 'papaparse';

/**
 * Bulk Post Data Interface
 */
export interface BulkPostData {
  title?: string;
  content: string;
  scheduledFor: Date;
  platforms: string[]; // Platform IDs or names
  mediaUrls?: string[];
  linkUrl?: string;
  hashtags?: string[];
  clientId?: string;
}

/**
 * Bulk Import Result Interface
 */
export interface BulkImportResult {
  success: number;
  failed: number;
  total: number;
  errors: Array<{ row: number; error: string; data?: any }>;
  successfulPosts: Post[];
}

/**
 * Bulk Scheduler Service (Foundation)
 *
 * This service provides foundation for bulk scheduling features:
 * - Import posts from CSV/Excel files
 * - Validate and parse bulk data
 * - Schedule multiple posts at once
 * - Handle errors and provide detailed feedback
 */
@Injectable()
export class BulkSchedulerService {
  private readonly logger = new Logger(BulkSchedulerService.name);

  constructor(
    @InjectRepository(Post)
    private postRepository: Repository<Post>,
    @InjectRepository(PostPlatform)
    private postPlatformRepository: Repository<PostPlatform>,
    @InjectRepository(PostSchedule)
    private postScheduleRepository: Repository<PostSchedule>,
    @InjectRepository(SocialAccount)
    private socialAccountRepository: Repository<SocialAccount>,
  ) {}

  /**
   * Import posts from CSV file
   *
   * @param fileContent CSV file content
   * @param organizationId Organization ID
   * @param createdBy User ID creating the posts
   * @returns Import result with successes and errors
   */
  async importFromCSV(
    fileContent: string,
    organizationId: string,
    createdBy: string,
  ): Promise<BulkImportResult> {
    this.logger.log(`Importing posts from CSV for org ${organizationId}`);

    try {
      // Parse CSV
      const parsed = Papa.parse(fileContent, {
        header: true,
        skipEmptyLines: true,
        transformHeader: (header) => header.trim().toLowerCase(),
      });

      if (parsed.errors.length > 0) {
        throw new BadRequestException(
          `CSV parsing errors: ${parsed.errors[0].message}`,
        );
      }

      // Process rows
      return await this.processBulkData(
        parsed.data,
        organizationId,
        createdBy,
      );
    } catch (error) {
      this.logger.error(`CSV import failed: ${error.message}`);
      throw error;
    }
  }

  /**
   * Import posts from Excel file
   *
   * @param fileBuffer Excel file buffer
   * @param organizationId Organization ID
   * @param createdBy User ID creating the posts
   * @returns Import result with successes and errors
   */
  async importFromExcel(
    fileBuffer: Buffer,
    organizationId: string,
    createdBy: string,
  ): Promise<BulkImportResult> {
    this.logger.log(`Importing posts from Excel for org ${organizationId}`);

    // TODO: Install xlsx package and uncomment this
    throw new Error('Excel import not yet implemented. Please install xlsx package.');

    /* try {
      // Parse Excel
      const workbook = XLSX.read(fileBuffer, { type: 'buffer' });
      const sheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[sheetName];

      // Convert to JSON
      const data = XLSX.utils.sheet_to_json(worksheet, {
        raw: false,
        defval: '',
      });

      // Normalize keys
      const normalizedData = data.map((row: any) => {
        const normalized: any = {};
        Object.keys(row).forEach(key => {
          normalized[key.trim().toLowerCase()] = row[key];
        });
        return normalized;
      });

      // Process rows
      return await this.processBulkData(
        normalizedData,
        organizationId,
        createdBy,
      );
    } catch (error) {
      this.logger.error(`Excel import failed: ${error.message}`);
      throw error;
    } */
  }

  /**
   * Schedule multiple posts from structured data
   *
   * @param posts Array of post data
   * @param organizationId Organization ID
   * @param createdBy User ID creating the posts
   * @returns Import result
   */
  async bulkSchedule(
    posts: BulkPostData[],
    organizationId: string,
    createdBy: string,
  ): Promise<BulkImportResult> {
    this.logger.log(`Bulk scheduling ${posts.length} posts for org ${organizationId}`);

    const result: BulkImportResult = {
      success: 0,
      failed: 0,
      total: posts.length,
      errors: [],
      successfulPosts: [],
    };

    for (let i = 0; i < posts.length; i++) {
      try {
        const postData = posts[i];

        // Validate post data
        this.validatePostData(postData);

        // Get social accounts
        const socialAccounts = await this.resolveSocialAccounts(
          postData.platforms,
          organizationId,
        );

        if (socialAccounts.length === 0) {
          throw new Error('No valid social accounts found');
        }

        // Create post
        const post = await this.createScheduledPost(
          postData,
          socialAccounts,
          organizationId,
          createdBy,
        );

        result.successfulPosts.push(post);
        result.success++;
      } catch (error) {
        result.failed++;
        result.errors.push({
          row: i + 1,
          error: error.message,
          data: posts[i],
        });
      }
    }

    this.logger.log(
      `Bulk schedule complete: ${result.success} succeeded, ${result.failed} failed`,
    );

    return result;
  }

  /**
   * Generate template CSV for bulk import
   *
   * @returns CSV template string
   */
  generateCSVTemplate(): string {
    const headers = [
      'title',
      'content',
      'scheduledFor',
      'platforms',
      'mediaUrls',
      'linkUrl',
      'hashtags',
      'clientId',
    ];

    const example = [
      'My First Post',
      'This is an example post with #hashtags',
      '2024-12-31 10:00:00',
      'facebook,twitter,linkedin',
      'https://example.com/image1.jpg,https://example.com/image2.jpg',
      'https://example.com',
      '#marketing #socialmedia',
      '',
    ];

    return [headers.join(','), example.join(',')].join('\n');
  }

  /**
   * Generate template Excel for bulk import
   *
   * @returns Excel buffer
   */
  generateExcelTemplate(): Buffer {
    // TODO: Install xlsx package and uncomment this
    throw new Error('Excel template generation not yet implemented. Please install xlsx package.');

    /* const data = [
      {
        title: 'My First Post',
        content: 'This is an example post with #hashtags',
        scheduledFor: '2024-12-31 10:00:00',
        platforms: 'facebook,twitter,linkedin',
        mediaUrls: 'https://example.com/image1.jpg,https://example.com/image2.jpg',
        linkUrl: 'https://example.com',
        hashtags: '#marketing #socialmedia',
        clientId: '',
      },
    ];

    const worksheet = XLSX.utils.json_to_sheet(data);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Posts');

    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer; */
  }

  // ===== Private Helper Methods =====

  private async processBulkData(
    data: any[],
    organizationId: string,
    createdBy: string,
  ): Promise<BulkImportResult> {
    const posts: BulkPostData[] = data.map(row => ({
      title: row.title || '',
      content: row.content || '',
      scheduledFor: new Date(row.scheduledfor || row.scheduledFor || row['scheduled for']),
      platforms: this.parseCommaSeparated(row.platforms),
      mediaUrls: row.mediaurls || row.mediaUrls
        ? this.parseCommaSeparated(row.mediaurls || row.mediaUrls)
        : undefined,
      linkUrl: row.linkurl || row.linkUrl,
      hashtags: row.hashtags ? this.parseCommaSeparated(row.hashtags) : undefined,
      clientId: row.clientid || row.clientId,
    }));

    return this.bulkSchedule(posts, organizationId, createdBy);
  }

  private validatePostData(data: BulkPostData): void {
    if (!data.content || data.content.trim() === '') {
      throw new Error('Content is required');
    }

    if (!data.scheduledFor || isNaN(data.scheduledFor.getTime())) {
      throw new Error('Valid scheduled date is required');
    }

    if (!data.platforms || data.platforms.length === 0) {
      throw new Error('At least one platform is required');
    }

    // Check if scheduled date is in the future
    if (data.scheduledFor < new Date()) {
      throw new Error('Scheduled date must be in the future');
    }
  }

  private async resolveSocialAccounts(
    platforms: string[],
    organizationId: string,
  ): Promise<SocialAccount[]> {
    const accounts: SocialAccount[] = [];

    for (const platform of platforms) {
      // Check if it's an ID or platform name
      let account: SocialAccount | null;

      if (platform.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)) {
        // It's a UUID
        account = await this.socialAccountRepository.findOne({
          where: { id: platform, organizationId },
        });
      } else {
        // It's a platform name, get first account
        account = await this.socialAccountRepository.findOne({
          where: {
            platform: platform.toLowerCase() as any,
            organizationId,
          },
        });
      }

      if (account) {
        accounts.push(account);
      }
    }

    return accounts;
  }

  private async createScheduledPost(
    data: BulkPostData,
    socialAccounts: SocialAccount[],
    organizationId: string,
    createdBy: string,
  ): Promise<Post> {
    // Create post entity
    const postEntity = this.postRepository.create({
      title: data.title || this.generateTitleFromContent(data.content),
      content: data.content,
      status: PostStatus.SCHEDULED,
      organizationId,
      clientId: data.clientId,
      createdById: createdBy,
      mediaUrls: data.mediaUrls,
      linkUrl: data.linkUrl,
    });

    const savedResult = await this.postRepository.save(postEntity);
    const savedPost = Array.isArray(savedResult) ? savedResult[0] : savedResult;

    // Create schedule
    const schedule = this.postScheduleRepository.create({
      postId: savedPost.id,
      scheduledFor: data.scheduledFor,
      frequency: ScheduleFrequency.ONCE,
      timezone: 'UTC',
      isActive: true,
      nextRunAt: data.scheduledFor,
    });

    await this.postScheduleRepository.save(schedule);

    // Create post platforms
    const postPlatforms = socialAccounts.map(account =>
      this.postPlatformRepository.create({
        postId: savedPost.id,
        socialAccountId: account.id,
        platformSpecificContent: data.content,
        publishStatus: PublishStatus.PENDING,
      }),
    );

    await this.postPlatformRepository.save(postPlatforms);

    savedPost.platforms = postPlatforms;

    return savedPost;
  }

  private parseCommaSeparated(value: string): string[] {
    if (!value) return [];
    return value
      .split(',')
      .map(item => item.trim())
      .filter(item => item !== '');
  }

  private generateTitleFromContent(content: string): string {
    const maxLength = 50;
    if (content.length <= maxLength) {
      return content;
    }
    return content.substring(0, maxLength - 3) + '...';
  }
}

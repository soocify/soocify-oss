import { isValidTimeZone } from '../../common/utils/zoned-time';
import { Injectable, NotFoundException, ForbiddenException, InternalServerErrorException, Logger, BadRequestException, HttpException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource, In } from 'typeorm';
import { Organization } from './entities/organization.entity';
import { User } from '../users/entities/user.entity';
import { SocialAccount } from '../social-accounts/entities/social-account.entity';
import { Post } from '../posts/entities/post.entity';
import { Client } from '../clients/entities/client.entity';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import { CreateClientDto } from './dto/create-client.dto';
import { AccountType, PostStatus, PaymentStatus, OrganizationApprovalStatus } from '@/common/enums';
import { AccountTypesService } from '../account-types/account-types.service';
import { MailService } from '../mail/mail.service';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';

@Injectable()
export class OrganizationsService {
  private readonly logger = new Logger(OrganizationsService.name);

  constructor(
    @InjectRepository(Organization)
    private organizationRepository: Repository<Organization>,
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @InjectRepository(SocialAccount)
    private socialAccountRepository: Repository<SocialAccount>,
    @InjectRepository(Post)
    private postRepository: Repository<Post>,
    @InjectRepository(Client)
    private clientRepository: Repository<Client>,
    private dataSource: DataSource,
    private readonly accountTypesService: AccountTypesService,
    private readonly mailService: MailService,
    private readonly subscriptionLimits: SubscriptionLimitsService,
  ) {}

  /**
   * The approval queue, oldest first. Defaults to what is waiting for a
   * decision, but any status can be listed: an admin who needs to take an
   * approval back has to be able to find the account first.
   */
  async findPendingApproval(
    params: { page?: number; limit?: number; accountType?: string; status?: string } = {},
  ) {
    const { page = 1, limit = 20, accountType, status } = params;

    // Never interpolated from the caller: an unrecognised status falls back to
    // the queue rather than becoming a query for nothing.
    const valid = Object.values(OrganizationApprovalStatus) as string[];
    const approvalStatus =
      status && valid.includes(status) ? status : OrganizationApprovalStatus.PENDING;

    const query = this.organizationRepository
      .createQueryBuilder('organization')
      .where('organization.approvalStatus = :status', { status: approvalStatus });

    if (accountType) {
      query.andWhere('organization.accountType = :accountType', { accountType });
    }

    const [items, total] = await query
      // Newest sign-up first: it is the one most likely to be waiting on an answer right now.
      .orderBy('organization.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    // Who to write to about the account. The queue showed a dash in the contact
    // column for every row, which left an admin with no way to reach the person
    // whose signup they are deciding on.
    const contacts = items.length
      ? await this.organizationRepository.manager.query(
          `SELECT DISTINCT ON (m."organization_id") m."organization_id" AS organization_id, u."email" AS email
             FROM "organization_members" m
             JOIN "users" u ON u."id" = m."user_id"
            WHERE m."organization_id" = ANY($1)
              AND m."status" = 'accepted' AND m."is_active" = true AND u."is_active" = true
            ORDER BY m."organization_id", (m."role" = 'admin') DESC, m."joined_at" ASC`,
          [items.map((organization) => organization.id)],
        )
      : [];

    const contactByOrganization = new Map<string, string>(
      contacts.map((row: { organization_id: string; email: string }) => [row.organization_id, row.email]),
    );

    // What the reviewer is actually deciding on. Without it the queue offers a
    // name and a date, which is not enough to approve anybody on.
    const accountRows = items.length
      ? await this.socialAccountRepository
          .createQueryBuilder('account')
          .select('account.organizationId', 'organization_id')
          .addSelect('COUNT(*)', 'count')
          .where('account.organizationId IN (:...ids)', { ids: items.map((o) => o.id) })
          .andWhere('account.isActive = true')
          .groupBy('account.organizationId')
          .getRawMany()
      : [];

    const accountsByOrganization = new Map<string, number>(
      accountRows.map((row: { organization_id: string; count: string }) => [
        row.organization_id,
        Number(row.count) || 0,
      ]),
    );

    return {
      items: items.map((organization) => ({
        ...organization,
        contactEmail: contactByOrganization.get(organization.id) ?? null,
        socialAccountCount: accountsByOrganization.get(organization.id) ?? 0,
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async approve(organizationId: string, adminUserId: string): Promise<Organization> {
    const organization = await this.organizationRepository.findOne({ where: { id: organizationId } });
    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    // An account is approved on the strength of what it has connected. A
    // reviewer with nothing to look at is rubber-stamping, and connecting is
    // the one step that actually proves the person controls the profile they
    // claim — a typed handle proves nothing.
    const connected = await this.socialAccountRepository.count({
      where: { organizationId, isActive: true },
    });
    if (connected === 0) {
      throw new BadRequestException(
        `${organization.name} has not connected any social accounts yet. Ask them to connect at least one before approving.`,
      );
    }

    organization.approvalStatus = OrganizationApprovalStatus.APPROVED;
    organization.approvedAt = new Date();
    organization.approvedById = adminUserId;
    organization.rejectionReason = null;

    this.logger.log(`[Approval] Organization ${organizationId} approved by ${adminUserId}`);
    const saved = await this.organizationRepository.save(organization);

    // Signup creates a creator's profile switched off while they wait for review,
    // so approval is what puts them in the directory. With no profile row yet, the
    // first login creates one switched on.
    if (saved.accountType === AccountType.CREATOR) {
      await this.dataSource.query(
        `UPDATE "creator_profiles" SET "is_listed" = true WHERE "organization_id" = $1`,
        [organizationId],
      );
    }

    await this.notifyOwnerOfDecision(saved, 'approved');

    return saved;
  }

  async reject(organizationId: string, adminUserId: string, reason?: string): Promise<Organization> {
    const organization = await this.organizationRepository.findOne({ where: { id: organizationId } });
    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    organization.approvalStatus = OrganizationApprovalStatus.REJECTED;
    organization.approvedById = adminUserId;
    organization.approvedAt = null;
    organization.rejectionReason = reason ?? null;

    this.logger.log(`[Approval] Organization ${organizationId} rejected by ${adminUserId}`);
    const saved = await this.organizationRepository.save(organization);

    await this.notifyOwnerOfDecision(saved, 'rejected');

    return saved;
  }

  /**
   * Put an already-decided account back into the review queue.
   *
   * `approvedById` is cleared rather than set to whoever reverted it: the column
   * records who approved, and naming the person who undid it there would read as
   * the opposite of what happened. Who reverted is in the audit trail, which
   * records every super-admin mutation.
   *
   * Deliberately sends no email. The owner loses the ability to publish, so
   * there is an argument for telling them, but the notifier only knows
   * 'approved' and 'rejected' and there is no template for "back under review" —
   * inventing one silently is worse than leaving it to be asked for.
   */
  async revertToPending(organizationId: string, adminUserId: string): Promise<Organization> {
    const organization = await this.organizationRepository.findOne({ where: { id: organizationId } });
    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    if (organization.approvalStatus === OrganizationApprovalStatus.PENDING) {
      return organization;
    }

    const previous = organization.approvalStatus;
    organization.approvalStatus = OrganizationApprovalStatus.PENDING;
    organization.approvedAt = null;
    organization.approvedById = null;
    organization.rejectionReason = null;

    this.logger.log(
      `[Approval] Organization ${organizationId} moved from ${previous} back to pending by ${adminUserId}`,
    );

    return this.organizationRepository.save(organization);
  }

  /**
   * Tell the account owner what was decided. An account waiting on review has
   * no reason to keep checking, so the decision has to reach them — but a mail
   * failure must never undo a decision an admin already made.
   */
  private async notifyOwnerOfDecision(
    organization: Organization,
    decision: 'approved' | 'rejected',
  ): Promise<void> {
    try {
      const owner = await this.userRepository.findOne({
        where: { organizationId: organization.id },
        order: { createdAt: 'ASC' },
      });

      const to = owner?.email || organization.contactEmail;
      if (!to) {
        this.logger.warn(
          `[Approval] No address to notify for organization ${organization.id}; skipping the ${decision} email`,
        );
        return;
      }

      const dashboardUrl = `${process.env.FRONTEND_URL || ''}/dashboard`;

      if (decision === 'approved') {
        await this.mailService.sendTemplate({
          to,
          subject: `${organization.name} is approved — you can publish now`,
          template: 'account-approved',
          data: {
            heading: 'Your account is approved',
            preheader: 'Publishing is unlocked.',
            firstName: owner?.firstName || 'there',
            organizationName: organization.name,
            dashboardUrl,
          },
        });
        return;
      }

      await this.mailService.sendTemplate({
        to,
        subject: `About your ${organization.name} account`,
        template: 'account-rejected',
        data: {
          heading: 'Publishing is not available for this account',
          preheader: 'We could not approve this account for publishing.',
          accent: '#c62828',
          firstName: owner?.firstName || 'there',
          organizationName: organization.name,
          reason: organization.rejectionReason || undefined,
        },
      });
    } catch (error) {
      // Logged by MailService; the decision stands either way.
      this.logger.error(
        `[Approval] Could not send the ${decision} email for organization ${organization.id}`,
        error as Error,
      );
    }
  }

  async findAllWithFilters(params: {
    page?: number;
    limit?: number;
    search?: string;
    accountType?: AccountType;
    isActive?: boolean;
  }) {
    const { page = 1, limit = 10, search, accountType, isActive } = params;

    const queryBuilder = this.organizationRepository
      .createQueryBuilder('organization')
      .select([
        'organization.id',
        'organization.name',
        'organization.slug',
        'organization.accountType',
        'organization.isActive',
        'organization.subscriptionStatus',
        'organization.isOnTrial',
        'organization.trialEndDate',
        'organization.createdAt',
        'organization.companyName',
        'organization.contactEmail',
      ]);

    // Apply filters
    if (accountType) {
      queryBuilder.andWhere('organization.accountType = :accountType', { accountType });
    }

    if (isActive !== undefined) {
      queryBuilder.andWhere('organization.isActive = :isActive', { isActive });
    }

    if (search) {
      queryBuilder.andWhere(
        '(organization.name ILIKE :search OR organization.slug ILIKE :search OR organization.companyName ILIKE :search OR organization.contactEmail ILIKE :search)',
        { search: `%${search}%` },
      );
    }

    // Exclude clients (they are managed by their parent agency)
    queryBuilder.andWhere('organization.accountType != :clientType', { clientType: AccountType.CLIENT });

    // Exclude platform owner organization
    queryBuilder.andWhere('organization.slug != :platformSlug', { platformSlug: 'platform' });
    queryBuilder.andWhere('organization.name != :platformName', { platformName: 'Platform Administration' });

    // Get total count
    const total = await queryBuilder.getCount();

    // Apply pagination
    const skip = (page - 1) * limit;
    queryBuilder.skip(skip).take(limit);

    // Order by creation date (newest first)
    queryBuilder.orderBy('organization.createdAt', 'DESC');

    const organizations = await queryBuilder.getMany();

    const data = organizations;

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findById(id: string): Promise<Organization> {
    try {
      const organization = await this.organizationRepository.findOne({
        where: { id },
      });

      if (!organization) {
        throw new NotFoundException('Organization not found');
      }

      return organization;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.logger.error(`Error finding organization by id ${id}:`, error);
      throw new InternalServerErrorException('Failed to retrieve organization');
    }
  }

  async findBySlug(slug: string): Promise<Organization | null> {
    return this.organizationRepository.findOne({
      where: { slug },
    });
  }

  async existsBySlug(slug: string): Promise<boolean> {
    const count = await this.organizationRepository.count({
      where: { slug },
    });
    return count > 0;
  }

  async update(id: string, updateDto: UpdateOrganizationDto): Promise<Organization> {
    try {
      const organization = await this.findById(id);

      // Don't allow slug changes through this endpoint
      // Also strip description and language as they don't exist in DB yet
      const { slug, description, language, approval, ...updateData } = updateDto as any;

      // A schedule may not ask for more refreshes than the plan allows. Checked
      // here rather than only in the UI: the times are what the scheduler acts
      // on, so an unchecked list would spend an allowance the customer does not
      // have, once a day, for ever.
      if (Array.isArray(updateData.autoSyncTimes)) {
        const unique = Array.from(new Set<string>(updateData.autoSyncTimes)).sort();
        const max = await this.subscriptionLimits.maxDailySyncs(id);

        if (max !== -1 && unique.length > max) {
          throw new BadRequestException(
            max === 1
              ? 'Your plan includes one channel refresh a day, so you can set one sync time. Upgrade to schedule more.'
              : `Your plan includes ${max} channel refreshes a day, so you can set at most ${max} sync times. Upgrade to schedule more.`,
          );
        }
        updateData.autoSyncTimes = unique;
      }

      Object.assign(organization, updateData);

      // A timezone picked by a person is final: sign-ins stop adopting the device's.
      if (typeof updateData.timezone === 'string' && updateData.timezone) {
        if (!isValidTimeZone(updateData.timezone)) {
          throw new BadRequestException(`${updateData.timezone} is not a timezone. Use a name like Asia/Kathmandu.`);
        }
        organization.settings = { ...(organization.settings || {}), timezoneChosen: true };
      }

      // Settings are merged, not replaced: sending only `approval` must not
      // wipe out any other settings group stored alongside it.
      if (approval) {
        // Turning approvals ON is the paid action. Turning them off stays open so
        // an organization that downgrades is never trapped behind a review step
        // its plan no longer supports — that would block publishing entirely.
        const turningOn =
          approval.requireApproval === true ||
          approval.enabled === true ||
          approval.required === true;
        if (turningOn) {
          await this.subscriptionLimits.assertCapability(
            id,
            'hasApprovalWorkflows',
            'Approval workflows',
          );
        }

        organization.settings = {
          ...(organization.settings || {}),
          approval: { ...(organization.settings?.approval || {}), ...approval },
        };
      }
      return await this.organizationRepository.save(organization);
    } catch (error) {
      // A deliberate 4xx is the answer, not a failure: not found, a feature the
      // plan does not include, a schedule longer than the allowance. Only
      // NotFoundException was let through, so every other refusal arrived as
      // "Failed to update organization" with a 500 — including the approval
      // capability check above, whose whole job is to say "upgrade to use it".
      if (error instanceof HttpException) {
        throw error;
      }
      this.logger.error(`Error updating organization ${id}:`, error);
      throw new InternalServerErrorException('Failed to update organization');
    }
  }

  /**
   * The people in an organization, with the role they hold *there*.
   *
   * Role lives on the membership, not the user: the same person can administer
   * one organization and only view another. Selecting `role` from `users` threw
   * "Property role was not found in User" and took the whole page down with it.
   */
  async getMembers(organizationId: string): Promise<any[]> {
    return this.userRepository
      .createQueryBuilder('user')
      .innerJoin(
        'organization_members',
        'membership',
        'membership.user_id = user.id AND membership.organization_id = :organizationId',
        { organizationId },
      )
      .select([
        'user.id AS id',
        'user.email AS email',
        // Property paths, so TypeORM quotes them: a raw `user.first_name` reaches Postgres
        // as the reserved word `user` and fails to parse.
        'user.firstName AS "firstName"',
        'user.lastName AS "lastName"',
        'user.isActive AS "isActive"',
        'user.createdAt AS "createdAt"',
        'user.lastLoginAt AS "lastLoginAt"',
        'membership.role AS role',
      ])
      .getRawMany();
  }

  async getCurrentOrganization(organizationId: string): Promise<Organization> {
    const org = await this.findById(organizationId);

    // What this organization's type can do — clients, review — travels with the
    // organization so the UI never has to hardcode 'agency' to know.
    (org as Organization & { accountTypeDefinition?: unknown }).accountTypeDefinition =
      await this.accountTypesService.describe(org.accountType);

    return org;
  }

  async getClients(parentOrgId: string): Promise<Organization[]> {
    return this.organizationRepository.find({
      where: { parentOrgId },
      order: { createdAt: 'DESC' },
    });
  }

  async getClient(parentOrgId: string, clientId: string): Promise<Organization> {
    const client = await this.organizationRepository.findOne({
      where: { id: clientId, parentOrgId },
    });

    if (!client) {
      throw new NotFoundException('Client not found');
    }

    return client;
  }

  async createClient(parentOrgId: string, clientData: CreateClientDto): Promise<Organization> {
    // Use transaction to prevent race conditions with slug generation
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const parentOrg = await queryRunner.manager.findOne(Organization, {
        where: { id: parentOrgId },
      });

      if (!parentOrg) {
        throw new NotFoundException('Parent organization not found');
      }

      // Check if parent is an agency
      if (parentOrg.accountType !== AccountType.AGENCY) {
        throw new ForbiddenException('Only agencies can create clients');
      }

      // Check client limit
      const currentClientsCount = await queryRunner.manager.count(Organization, {
        where: { parentOrgId },
      });
      if (parentOrg.maxClients && currentClientsCount >= parentOrg.maxClients) {
        throw new ForbiddenException('Client limit reached. Please upgrade your plan.');
      }

      // Auto-generate slug from companyName if not provided
      let finalSlug = clientData.slug;
      if (!finalSlug && clientData.companyName) {
        let baseSlug = clientData.companyName
          .toLowerCase()
          .replace(/[^a-z0-9\s-]/g, '') // Remove special characters
          .replace(/\s+/g, '-') // Replace spaces with hyphens
          .replace(/-+/g, '-') // Replace multiple hyphens with single hyphen
          .substring(0, 50); // Limit length

        // Handle empty slug after sanitization
        if (!baseSlug) {
          baseSlug = 'client';
        }

        // Ensure uniqueness within transaction (prevents TOCTOU race condition)
        finalSlug = baseSlug;
        let counter = 1;
        const maxAttempts = 100; // Prevent infinite loop
        while (counter <= maxAttempts) {
          const existingCount = await queryRunner.manager.count(Organization, {
            where: { slug: finalSlug },
          });
          if (existingCount === 0) {
            break;
          }
          finalSlug = `${baseSlug}-${counter}`;
          counter++;
        }

        if (counter > maxAttempts) {
          throw new BadRequestException('Unable to generate unique slug. Please provide a custom slug.');
        }
      }

      const client = queryRunner.manager.create(Organization, {
        name: clientData.companyName, // Map companyName to name field
        companyName: clientData.companyName,
        slug: finalSlug,
        industry: clientData.industry,
        contactEmail: clientData.contactEmail,
        contactPhone: clientData.contactPhone,
        website: clientData.website,
        companySize: clientData.companySize,
        vatNumber: clientData.vatNumber,
        panNumber: clientData.panNumber,
        billingAddress: clientData.billingAddress,
        parentOrgId,
        accountType: AccountType.CLIENT,
        isOnTrial: false, // Clients don't have trials
        subscriptionStatus: 'active', // Managed by parent agency
      });

      const savedClient = await queryRunner.manager.save(client);
      await queryRunner.commitTransaction();

      return savedClient;
    } catch (error) {
      await queryRunner.rollbackTransaction();

      if (error instanceof NotFoundException || error instanceof ForbiddenException || error instanceof BadRequestException) {
        throw error;
      }
      this.logger.error(`Error creating client for organization ${parentOrgId}:`, error);
      throw new InternalServerErrorException('Failed to create client');
    } finally {
      await queryRunner.release();
    }
  }

  async deleteClient(parentOrgId: string, clientId: string): Promise<void> {
    const client = await this.findById(clientId);

    if (client.parentOrgId !== parentOrgId) {
      throw new ForbiddenException('You can only delete your own clients');
    }

    await this.organizationRepository.remove(client);
  }

  async updateStatus(id: string, isActive: boolean): Promise<Organization> {
    const organization = await this.findById(id);
    organization.isActive = isActive;
    return this.organizationRepository.save(organization);
  }

  async updatePlan(id: string, plan: string): Promise<Organization> {
    const organization = await this.findById(id);
    organization.subscriptionStatus = plan;
    return this.organizationRepository.save(organization);
  }

  async getOrganizationDetailsForAdmin(id: string): Promise<any> {
    this.logger.log(`[getOrganizationDetailsForAdmin] Fetching details for org: ${id}`);

    const organization = await this.findById(id);
    this.logger.log(`[getOrganizationDetailsForAdmin] Organization found: ${organization.name}, accountType: ${organization.accountType}`);

    // Get users for this organization
    // Same reason as getMembers: the role is a property of the membership.
    const users = await this.getMembers(id);
    this.logger.log(`[getOrganizationDetailsForAdmin] Users found: ${users.length}`);

    // Get clients from the clients table (not sub-organizations)
    const clients = await this.clientRepository.find({
      where: { organizationId: id },
      select: ['id', 'name', 'companyName', 'email', 'isActive', 'createdAt'],
    });
    this.logger.log(`[getOrganizationDetailsForAdmin] Clients found: ${clients.length}`);
    this.logger.log(`[getOrganizationDetailsForAdmin] Client IDs: ${clients.map(c => c.id).join(', ')}`);

    // Get client IDs for querying related data
    const clientIds = clients.map(c => c.id);
    this.logger.log(`[getOrganizationDetailsForAdmin] Client IDs for social account query: ${clientIds.join(', ')}`);

    // Get social accounts - they are linked to clients via clientId
    // Also get any social accounts directly linked to the organization
    let socialAccounts: SocialAccount[] = [];
    if (clientIds.length > 0) {
      socialAccounts = await this.socialAccountRepository.find({
        where: [
          { organizationId: id },
          { clientId: In(clientIds) },
        ],
        select: ['id', 'platform', 'accountName', 'isActive', 'createdAt', 'clientId'],
      });
    } else {
      socialAccounts = await this.socialAccountRepository.find({
        where: { organizationId: id },
        select: ['id', 'platform', 'accountName', 'isActive', 'createdAt', 'clientId'],
      });
    }
    this.logger.log(`[getOrganizationDetailsForAdmin] Social accounts found: ${socialAccounts.length}`);

    // Get posts for this org and its clients
    let posts: Post[] = [];
    if (clientIds.length > 0) {
      posts = await this.postRepository.find({
        where: [
          { organizationId: id },
          { clientId: In(clientIds) },
        ],
        select: ['id', 'status'],
      });
    } else {
      posts = await this.postRepository.find({
        where: { organizationId: id },
        select: ['id', 'status'],
      });
    }
    this.logger.log(`[getOrganizationDetailsForAdmin] Posts found: ${posts.length}`);

    // Calculate stats
    // What the organization has actually set up, beyond users and posts.
    //
    // These are the things a customer builds before they get value from the
    // product — categories to plan against, feeds to import from, competitors to
    // measure against. An organization with none of them is one that signed up
    // and stopped, which is worth being able to see from here without opening
    // their account.
    //
    // One query, because six round trips to answer "how many of each" on a page
    // that already makes several is a waste of a connection.
    const [content] = await this.organizationRepository.query(
      `
      SELECT
        (SELECT count(*) FROM content_categories WHERE organization_id = $1) AS categories,
        (SELECT count(*) FROM hashtag_collections WHERE organization_id = $1) AS "hashtagSets",
        (SELECT count(*) FROM rss_feeds WHERE organization_id = $1) AS "rssFeeds",
        (SELECT count(*) FROM rss_feeds WHERE organization_id = $1 AND is_active = true) AS "rssFeedsActive",
        (SELECT count(*) FROM competitor_accounts WHERE organization_id = $1) AS competitors,
        (SELECT count(*) FROM short_links WHERE organization_id = $1) AS links,
        (SELECT count(*) FROM music_tracks WHERE organization_id = $1) AS "musicTracks"
      `,
      [id],
    );

    const stats = {
      userCount: users.length,
      activeUserCount: users.filter(u => u.isActive).length,
      clientCount: clients.length,
      socialAccountCount: socialAccounts.length,
      posts: {
        total: posts.length,
        published: posts.filter(p => p.status === PostStatus.PUBLISHED).length,
        scheduled: posts.filter(p => p.status === PostStatus.SCHEDULED).length,
        draft: posts.filter(p => p.status === PostStatus.DRAFT).length,
      },
      content: {
        categories: Number(content.categories),
        hashtagSets: Number(content.hashtagSets),
        rssFeeds: Number(content.rssFeeds),
        rssFeedsActive: Number(content.rssFeedsActive),
        competitors: Number(content.competitors),
        links: Number(content.links),
        musicTracks: Number(content.musicTracks),
      },
    };
    this.logger.log(`[getOrganizationDetailsForAdmin] Stats: ${JSON.stringify(stats)}`);

    return {
      ...organization,
      users,
      clients: clients.map(c => ({
        id: c.id,
        name: c.name || c.companyName,
        companyName: c.companyName,
        email: c.email,
        isActive: c.isActive,
        createdAt: c.createdAt,
      })),
      socialAccounts: socialAccounts.map(sa => ({
        id: sa.id,
        platform: sa.platform,
        accountName: sa.accountName,
        isActive: sa.isActive,
        createdAt: sa.createdAt,
      })),
      stats,
    };
  }
}
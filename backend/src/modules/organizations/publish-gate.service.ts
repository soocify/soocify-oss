import { Injectable, ForbiddenException, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Organization } from './entities/organization.entity';
import { OrganizationApprovalStatus } from '../../common/enums';

/**
 * The one check standing between an organization and a real social account.
 *
 * Account types the platform owner flagged `requires_approval` (creator, out of
 * the box) sign up free and can draft and connect accounts immediately, but
 * neither scheduling nor publishing is available until an admin approves them.
 * Kept in its own tiny service so every path that queues or sends can call it
 * without pulling in OrganizationsService and its dependencies.
 */
@Injectable()
export class PublishGateService {
  constructor(
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
  ) {}

  async assertCanPublish(organizationId: string): Promise<void> {
    if (!organizationId) {
      throw new NotFoundException('Organization not found');
    }

    const organization = await this.organizationRepository.findOne({
      where: { id: organizationId },
      select: ['id', 'approvalStatus', 'rejectionReason'],
    });

    if (!organization) {
      throw new NotFoundException('Organization not found');
    }

    if (organization.approvalStatus === OrganizationApprovalStatus.PENDING) {
      throw new ForbiddenException(
        'Your account is still being reviewed. You can draft posts and connect accounts; scheduling and publishing unlock once it is approved.',
      );
    }

    if (organization.approvalStatus === OrganizationApprovalStatus.REJECTED) {
      throw new ForbiddenException(
        organization.rejectionReason
          ? `This account cannot publish: ${organization.rejectionReason}`
          : 'This account was not approved for publishing.',
      );
    }
  }

  /** Non-throwing form, for the scheduler and anywhere a skip beats an error. */
  async canPublish(organizationId: string): Promise<boolean> {
    try {
      await this.assertCanPublish(organizationId);
      return true;
    } catch {
      return false;
    }
  }
}

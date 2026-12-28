import { Injectable, NotFoundException, BadRequestException, ConflictException, InternalServerErrorException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Client } from './entities/client.entity';
import { User } from '../users/entities/user.entity';
import { CreateClientDto } from './dto/create-client.dto';
import { SubscriptionLimitsService } from '../subscriptions/subscription-limits.service';
import { UpdateClientDto } from './dto/update-client.dto';

@Injectable()
export class ClientsService {
  private readonly logger = new Logger(ClientsService.name);

  constructor(
    @InjectRepository(Client)
    private clientRepository: Repository<Client>,
    @InjectRepository(User)
    private userRepository: Repository<User>,
    private readonly subscriptionLimits: SubscriptionLimitsService,
  ) {}

  /**
   * Create a new client for an organization (agency)
   */
  async create(organizationId: string, createClientDto: CreateClientDto): Promise<Client> {
    try {
      this.logger.log(`Creating client for organization: ${organizationId}`);

      // The plan's client allowance. Implemented long ago and never called, so an
      // agency plan's client cap was advertised and not applied.
      await this.subscriptionLimits.checkClientCreationLimit(organizationId);

      // Generate slug from name
      const slug = this.generateSlug(createClientDto.name);

      // Check if slug already exists
      const existingClient = await this.clientRepository.findOne({
        where: { slug },
      });

      if (existingClient) {
        throw new ConflictException(`A client with slug "${slug}" already exists. Please use a different name.`);
      }

      const client = this.clientRepository.create({
        ...createClientDto,
        organizationId,
        slug,
      });

      const savedClient = await this.clientRepository.save(client);
      this.logger.log(`Client created: ${savedClient.id} (${savedClient.slug})`);

      return savedClient;
    } catch (error) {
      if (error instanceof ConflictException) {
        throw error;
      }
      this.logger.error(`Error creating client for organization ${organizationId}:`, error);
      throw new InternalServerErrorException('Failed to create client');
    }
  }

  /**
   * Get all clients for an organization
   */
  async findAll(organizationId: string): Promise<Client[]> {
    try {
      this.logger.log(`Finding all clients for organization: ${organizationId}`);

      const clients = await this.clientRepository.find({
        where: { organizationId },
        relations: ['socialAccounts'],
        order: { createdAt: 'DESC' },
      });

      this.logger.log(`Found ${clients.length} clients`);
      return clients;
    } catch (error) {
      this.logger.error(`Error finding clients for organization ${organizationId}:`, error);
      throw new InternalServerErrorException('Failed to retrieve clients');
    }
  }

  /**
   * Get a single client by ID
   */
  async findOne(id: string, organizationId: string): Promise<Client> {
    try {
      this.logger.log(`Finding client: ${id} for organization: ${organizationId}`);

      const client = await this.clientRepository.findOne({
        where: { id, organizationId },
        relations: ['socialAccounts', 'organization'],
      });

      if (!client) {
        throw new NotFoundException('Client not found');
      }

      return client;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.logger.error(`Error finding client ${id} for organization ${organizationId}:`, error);
      throw new InternalServerErrorException('Failed to retrieve client');
    }
  }

  /**
   * Get a client by slug
   */
  async findBySlug(slug: string, organizationId: string): Promise<Client> {
    try {
      this.logger.log(`Finding client by slug: ${slug} for organization: ${organizationId}`);

      const client = await this.clientRepository.findOne({
        where: { slug, organizationId },
        relations: ['socialAccounts', 'organization'],
      });

      if (!client) {
        throw new NotFoundException('Client not found');
      }

      return client;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.logger.error(`Error finding client by slug ${slug} for organization ${organizationId}:`, error);
      throw new InternalServerErrorException('Failed to retrieve client');
    }
  }

  /**
   * Update a client
   */
  async update(id: string, organizationId: string, updateClientDto: UpdateClientDto): Promise<Client> {
    try {
      this.logger.log(`Updating client: ${id}`);

      const client = await this.findOne(id, organizationId);

      // If name is being updated, regenerate slug
      if (updateClientDto.name && updateClientDto.name !== client.name) {
        const newSlug = this.generateSlug(updateClientDto.name);

        // Check if new slug conflicts with existing client
        const existingClient = await this.clientRepository.findOne({
          where: { slug: newSlug },
        });

        if (existingClient && existingClient.id !== client.id) {
          throw new ConflictException(`A client with slug "${newSlug}" already exists. Please use a different name.`);
        }

        client.slug = newSlug;
      }

      // Update fields
      Object.assign(client, updateClientDto);

      const updatedClient = await this.clientRepository.save(client);
      this.logger.log(`Client updated: ${updatedClient.id}`);

      return updatedClient;
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ConflictException) {
        throw error;
      }
      this.logger.error(`Error updating client ${id}:`, error);
      throw new InternalServerErrorException('Failed to update client');
    }
  }

  /**
   * Delete a client
   */
  async remove(id: string, organizationId: string): Promise<void> {
    console.log(`[ClientsService] Deleting client: ${id}`);

    const client = await this.findOne(id, organizationId);

    // Check if client has social accounts
    if (client.socialAccounts && client.socialAccounts.length > 0) {
      throw new BadRequestException(
        `Cannot delete client. Please remove all ${client.socialAccounts.length} social account(s) first.`
      );
    }

    await this.clientRepository.remove(client);
    console.log(`[ClientsService] Client deleted: ${id}`);
  }

  /**
   * Soft delete - mark as inactive
   */
  async deactivate(id: string, organizationId: string): Promise<Client> {
    console.log(`[ClientsService] Deactivating client: ${id}`);

    const client = await this.findOne(id, organizationId);
    client.isActive = false;

    const updatedClient = await this.clientRepository.save(client);
    console.log(`[ClientsService] Client deactivated: ${id}`);

    return updatedClient;
  }

  /**
   * Reactivate a client
   */
  async activate(id: string, organizationId: string): Promise<Client> {
    console.log(`[ClientsService] Activating client: ${id}`);

    const client = await this.findOne(id, organizationId);
    client.isActive = true;

    const updatedClient = await this.clientRepository.save(client);
    console.log(`[ClientsService] Client activated: ${id}`);

    return updatedClient;
  }

  /**
   * List assigned team members and available organization members for a client.
   */
  async getTeamMembers(id: string, organizationId: string) {
    const client = await this.findOne(id, organizationId);
    const orgUsers = await this.userRepository.find({
      where: { organizationId },
      select: ['id', 'firstName', 'lastName', 'email', 'avatarUrl', 'isActive'],
      order: { firstName: 'ASC', email: 'ASC' },
    });

    const rawAssignments: Array<{ userId: string; accessRole: string; assignedAt?: string }> =
      Array.isArray(client.metadata?.teamMembers) ? client.metadata.teamMembers : [];

    const usersById = new Map(orgUsers.map((u) => [u.id, u]));
    const assigned = rawAssignments
      .map((entry) => {
        const user = usersById.get(entry.userId);
        if (!user) return null;
        return {
          userId: user.id,
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          orgRole: user.role || 'member',
          avatarUrl: user.avatarUrl,
          isActive: user.isActive,
          accessRole: entry.accessRole || 'editor',
          assignedAt: entry.assignedAt || null,
        };
      })
      .filter(Boolean);

    const assignedIds = new Set(assigned.map((a: any) => a.userId));
    const available = orgUsers
      .filter((u) => !assignedIds.has(u.id))
      .map((u) => ({
        id: u.id,
        firstName: u.firstName,
        lastName: u.lastName,
        email: u.email,
        role: u.role,
        avatarUrl: u.avatarUrl,
        isActive: u.isActive,
      }));

    return { assigned, available };
  }

  async assignTeamMember(
    id: string,
    organizationId: string,
    userId: string,
    accessRole: 'manager' | 'editor' | 'viewer' = 'editor',
  ) {
    const client = await this.findOne(id, organizationId);
    const user = await this.userRepository.findOne({
      where: { id: userId, organizationId },
    });
    if (!user) {
      throw new NotFoundException('Team member not found in this organization');
    }

    const existing: Array<{ userId: string; accessRole: string; assignedAt?: string }> =
      Array.isArray(client.metadata?.teamMembers) ? [...client.metadata.teamMembers] : [];

    const idx = existing.findIndex((m) => m.userId === userId);
    if (idx >= 0) {
      existing[idx] = { ...existing[idx], accessRole };
    } else {
      existing.push({
        userId,
        accessRole,
        assignedAt: new Date().toISOString(),
      });
    }

    client.metadata = { ...(client.metadata || {}), teamMembers: existing };
    await this.clientRepository.save(client);
    return this.getTeamMembers(id, organizationId);
  }

  async updateTeamMemberRole(
    id: string,
    organizationId: string,
    userId: string,
    accessRole: 'manager' | 'editor' | 'viewer',
  ) {
    return this.assignTeamMember(id, organizationId, userId, accessRole);
  }

  async removeTeamMember(id: string, organizationId: string, userId: string) {
    const client = await this.findOne(id, organizationId);
    const existing: Array<{ userId: string; accessRole: string; assignedAt?: string }> =
      Array.isArray(client.metadata?.teamMembers) ? client.metadata.teamMembers : [];

    const filtered = existing.filter((m) => m.userId !== userId);
    client.metadata = { ...(client.metadata || {}), teamMembers: filtered };
    await this.clientRepository.save(client);
    return this.getTeamMembers(id, organizationId);
  }

  /**
   * Generate URL-friendly slug from name
   */
  private generateSlug(name: string): string {
    return name
      .toLowerCase()
      .trim()
      .replace(/[^\w\s-]/g, '') // Remove special characters
      .replace(/[\s_-]+/g, '-') // Replace spaces and underscores with hyphens
      .replace(/^-+|-+$/g, ''); // Remove leading/trailing hyphens
  }
}

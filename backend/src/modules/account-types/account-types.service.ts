import { Injectable, NotFoundException, ConflictException, BadRequestException, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AccountTypeDefinition } from './entities/account-type-definition.entity';
import { Organization } from '../organizations/entities/organization.entity';
import { CreateAccountTypeDto, UpdateAccountTypeDto } from './dto/account-type.dto';

// Empty array means every active, signup-selectable account type (company, agency, creator) is offered.
const SIGNUP_DISABLED_TYPES: string[] = [];

@Injectable()
export class AccountTypesService {
  private readonly logger = new Logger(AccountTypesService.name);

  constructor(
    @InjectRepository(AccountTypeDefinition)
    private readonly accountTypeRepository: Repository<AccountTypeDefinition>,
    @InjectRepository(Organization)
    private readonly organizationRepository: Repository<Organization>,
  ) {}

  /** Everything the platform owner manages, including the inactive ones. */
  async findAll(): Promise<AccountTypeDefinition[]> {
    return this.accountTypeRepository.find({ order: { sortOrder: 'ASC', label: 'ASC' } });
  }

  /** What the public signup form may offer. */
  async findSignupOptions(): Promise<AccountTypeDefinition[]> {
    const types = await this.accountTypeRepository.find({
      where: { isActive: true, isSelectableOnSignup: true },
      order: { sortOrder: 'ASC', label: 'ASC' },
    });
    // AGENCY DISABLED (later feature): agencies are not offered on signup for now. Existing agency
    // workspaces keep working. Remove this filter to offer agencies again.
    return types.filter((type) => !SIGNUP_DISABLED_TYPES.includes(type.key));
  }

  async findByKey(key: string): Promise<AccountTypeDefinition | null> {
    return this.accountTypeRepository.findOne({ where: { key } });
  }

  /**
   * Resolve the type a signup asked for, refusing anything the owner has not
   * published for self-serve signup.
   */
  async resolveForSignup(key: string): Promise<AccountTypeDefinition> {
    const accountType = await this.findByKey(key);
    // AGENCY DISABLED (later feature): SIGNUP_DISABLED_TYPES is refused here too, so the form cannot be bypassed.
    if (
      !accountType ||
      !accountType.isActive ||
      !accountType.isSelectableOnSignup ||
      SIGNUP_DISABLED_TYPES.includes(accountType.key)
    ) {
      throw new BadRequestException(`'${key}' is not an account type you can sign up for.`);
    }
    return accountType;
  }

  /**
   * The capabilities of a type, in the shape clients need to branch on. Falls
   * back to a plain single-brand workspace if the row has been retired, so an
   * organization on an unknown type still renders sensibly.
   */
  async describe(key: string): Promise<{
    key: string;
    label: string;
    allowsClients: boolean;
    requiresApproval: boolean;
    managesOrganization: boolean;
  }> {
    const accountType = await this.findByKey(key);
    return {
      key,
      label: accountType?.label ?? key,
      allowsClients: accountType?.allowsClients ?? false,
      requiresApproval: accountType?.requiresApproval ?? false,
      managesOrganization: accountType?.managesOrganization ?? true,
    };
  }

  async create(dto: CreateAccountTypeDto): Promise<AccountTypeDefinition> {
    const existing = await this.findByKey(dto.key);
    if (existing) {
      throw new ConflictException(`An account type with the key '${dto.key}' already exists.`);
    }
    const accountType = this.accountTypeRepository.create({ ...dto, isSystem: false });
    return this.accountTypeRepository.save(accountType);
  }

  async update(id: string, dto: UpdateAccountTypeDto): Promise<AccountTypeDefinition> {
    const accountType = await this.accountTypeRepository.findOne({ where: { id } });
    if (!accountType) {
      throw new NotFoundException('Account type not found');
    }
    Object.assign(accountType, dto);
    return this.accountTypeRepository.save(accountType);
  }

  /**
   * Removal is only allowed while nothing depends on the type. Deactivating is
   * the safe alternative: it hides the type from signup and leaves existing
   * organizations working.
   */
  async remove(id: string): Promise<{ success: true }> {
    const accountType = await this.accountTypeRepository.findOne({ where: { id } });
    if (!accountType) {
      throw new NotFoundException('Account type not found');
    }
    if (accountType.isSystem) {
      throw new BadRequestException('System account types cannot be deleted. Deactivate it instead.');
    }
    const inUse = await this.organizationRepository.count({ where: { accountType: accountType.key } });
    if (inUse > 0) {
      throw new BadRequestException(
        `${inUse} organization(s) still use this account type. Deactivate it instead of deleting it.`,
      );
    }
    await this.accountTypeRepository.remove(accountType);
    return { success: true };
  }
}

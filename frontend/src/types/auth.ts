export interface User {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: UserRole;
  /** Role in the account's own organization; `role` is the active workspace's. */
  homeRole?: UserRole;
  organizationId: string;
  organization?: Organization;
  avatarUrl?: string;
  isActive: boolean;
  isVerified: boolean;
  /** Set on invited accounts until the mailed temporary password is replaced. */
  mustChangePassword?: boolean;
  /** Bumped on every permissions change; compared with the cached permissions' version. */
  permissionsVersion?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  accountType: AccountType;
  logoUrl?: string;
  website?: string;
  timezone: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  subscriptionStatus: string;
  /** Plan name, e.g. 'starter'. Distinct from subscriptionStatus, which is the billing state. */
  selectedPlan?: string;
  planType?: string;
  isOnTrial?: boolean;
  trialEndDate: string;
  trialStartDate: string;
}

/** One organization an account belongs to, with the role it holds there. */
export interface OrganizationMembership {
  organizationId: string;
  name: string;
  slug: string;
  role: UserRole;
  /** The account's home organization — where sign-in lands by default. */
  isHome: boolean;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface LoginResponse {
  user: User;
  organization: Organization;
  /** Every organization this account can switch to, including the current one. */
  organizations?: OrganizationMembership[];
  accessToken: string;
  refreshToken: string;
}

export interface RegisterData {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  organizationName: string;
}

export enum UserRole {
  SUPER_ADMIN = 'super_admin',
  ADMIN = 'admin',
  MANAGER = 'manager',
  CONTENT_CREATOR = 'content_creator',
  VIEWER = 'viewer',
  CLIENT = 'client',
}

export enum AccountType {
  INDIVIDUAL = 'individual',
  // A one-person workspace named after its owner. The backend has had this
  // account type since creator signup shipped; the enum had not caught up, so
  // every comparison against it was a type error.
  CREATOR = 'creator',
  AGENCY = 'agency',
  CLIENT = 'client',
  PLATFORM = 'platform',
  COMPANY = 'company',
}
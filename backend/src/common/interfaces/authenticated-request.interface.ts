import { Request } from 'express';
import { UserRole, AccountType } from '../enums';

/**
 * Interface for the authenticated user object attached to request by JWT strategy
 */
export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  roleId: string | null;
  organizationId: string;
  organization?: {
    id: string;
    name: string;
    accountType: AccountType;
  };
}

/**
 * Express Request with authenticated user
 */
export interface AuthenticatedRequest extends Request {
  user: AuthenticatedUser;
}

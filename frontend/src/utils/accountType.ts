/**
 * Account-type capabilities, read from the organization rather than from a
 * hardcoded list of type names.
 *
 * The platform owner manages account types in the database, so a page that
 * tests `accountType === 'agency'` silently does the wrong thing the moment a
 * new type exists — a creator matched neither branch and loaded nothing. These
 * helpers ask what the type *can do* instead.
 */

interface AccountTypeDefinition {
  key?: string;
  label?: string;
  allowsClients?: boolean;
  requiresApproval?: boolean;
  managesOrganization?: boolean;
}

interface OrganizationLike {
  accountType?: string;
  accountTypeDefinition?: AccountTypeDefinition | null;
  approvalStatus?: string;
}

interface UserLike {
  organization?: OrganizationLike | null;
}

/** Does this account manage separate client workspaces? (Agencies do.) */
export function managesClients(user?: UserLike | null): boolean {
  const organization = user?.organization;
  if (!organization) return false;

  // A session stored before the capability was returned still has the type key.
  if (organization.accountTypeDefinition?.allowsClients === undefined) {
    return organization.accountType === 'agency';
  }

  return !!organization.accountTypeDefinition.allowsClients;
}

/** Does this account type need platform review before it can publish? */
export function requiresApproval(user?: UserLike | null): boolean {
  return !!user?.organization?.accountTypeDefinition?.requiresApproval;
}

/** Is this account cleared to publish right now? */
export function canPublish(user?: UserLike | null): boolean {
  const status = user?.organization?.approvalStatus;
  return status === undefined || status === 'approved';
}

/**
 * Does this account have a company profile to configure? A creator's workspace
 * is the creator, so there is no organization to name, brand or describe.
 */
export function managesOrganization(user?: UserLike | null): boolean {
  const definition = user?.organization?.accountTypeDefinition;
  // A session stored before the capability existed keeps the old behaviour.
  return definition?.managesOrganization ?? true;
}

/** Human-readable name of the account's type, for headings and chips. */
export function accountTypeLabel(user?: UserLike | null): string {
  const organization = user?.organization;
  return organization?.accountTypeDefinition?.label || organization?.accountType || '';
}

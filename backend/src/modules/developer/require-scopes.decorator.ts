import { SetMetadata } from '@nestjs/common';

export const REQUIRED_SCOPES = 'required_scopes';

/**
 * The scopes an API key needs for this route, in the same `resource:action`
 * vocabulary the roles use.
 */
export const RequireScopes = (...scopes: string[]) => SetMetadata(REQUIRED_SCOPES, scopes);

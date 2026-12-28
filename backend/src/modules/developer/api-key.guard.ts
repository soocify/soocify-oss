import { Injectable, CanActivate, ExecutionContext, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DeveloperService } from './developer.service';
import { REQUIRED_SCOPES } from './require-scopes.decorator';

/**
 * Authenticates the public API by `Authorization: Bearer sk_…`.
 *
 * A key acts for an organization, not a person: there is no session, no
 * membership to resolve, and the request carries whatever scopes the key was
 * given. Anything the key was not granted is refused with the scope it needed —
 * an integration that cannot see why it was refused gets fixed by guesswork.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly developerService: DeveloperService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const response = context.switchToHttp().getResponse();
    const header: string | undefined = request.headers?.authorization;

    // Tells an MCP client where to sign in (RFC 9728), which is what lets
    // claude.ai and other connector UIs offer "Connect" instead of a key field.
    const challenge = () => {
      const origin = String(process.env.API_URL || '').replace(/\/+$/, '');
      if (origin && response?.setHeader) {
        response.setHeader(
          'WWW-Authenticate',
          `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
        );
      }
    };

    if (!header?.startsWith('Bearer ')) {
      challenge();
      throw new UnauthorizedException('Send your API key as: Authorization: Bearer sk_…');
    }

    const key = await this.developerService.resolveKey(header.slice('Bearer '.length).trim());

    if (!key) {
      challenge();
      throw new UnauthorizedException('That API key is not valid, has expired, or was revoked.');
    }

    const required = this.reflector.getAllAndOverride<string[]>(REQUIRED_SCOPES, [
      context.getHandler(),
      context.getClass(),
    ]);

    for (const scope of required || []) {
      const [resource] = scope.split(':');
      const allowed =
        key.scopes.includes(scope) ||
        key.scopes.includes(`${resource}:*`) ||
        key.scopes.includes('*');

      if (!allowed) {
        throw new ForbiddenException(`This key does not have the "${scope}" scope.`);
      }
    }

    // Shaped like the user the rest of the code expects, so a controller reading
    // `organizationId` works the same whether a person or a key made the call.
    request.apiKey = key;
    request.user = { organizationId: key.organizationId, isApiKey: true, apiKeyId: key.id };

    return true;
  }
}

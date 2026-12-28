import { redactSecrets } from '../../common/utils/redact-secrets';
import { McpUsageMeter, clientFromKeyName } from '../usage/mcp-usage-meter.service';
import {
  Controller,
  Post,
  Get,
  Body,
  Req,
  Res,
  UseGuards,
  Logger,
  HttpCode,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags, ApiOperation, ApiSecurity, ApiExcludeEndpoint } from '@nestjs/swagger';
import { ApiKeyGuard } from '../developer/api-key.guard';
import { McpService } from './mcp.service';

/** The MCP revision this server implements. Clients send their own; we answer with ours. */
const PROTOCOL_VERSION = '2025-06-18';

const SOOCIFY_URL = String(process.env.FRONTEND_URL || 'https://soocify.com').replace(/\/+$/, '');

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, any>;
}

/**
 * The Soocify MCP server.
 *
 * MCP is JSON-RPC 2.0 over a single HTTP endpoint, which is why this is one
 * route rather than one per tool. Any MCP client speaks it — Claude and Claude
 * Code, ChatGPT, Perplexity, Cursor, n8n — so the integrations page is a list of
 * clients for this one server, not a list of separate integrations.
 *
 * Authentication is the same API key the public API takes, and a key acts for
 * exactly one organization: an agent can never reach past the account whose key
 * it was given.
 */
@ApiTags('mcp')
@ApiSecurity('api-key')
@Controller('mcp')
export class McpController {
  private readonly logger = new Logger(McpController.name);

  constructor(
    private readonly mcpService: McpService,
    private readonly usage: McpUsageMeter,
  ) {}

  /** Count one MCP call for the admin usage report. Never throws. */
  private meter(request: any, tool: string, started: number, failed: boolean) {
    try {
      if (!request?.apiKey?.id || !request?.user?.organizationId) return;
      this.usage.record({
        organizationId: request.user.organizationId,
        apiKeyId: request.apiKey.id,
        client: clientFromKeyName(request.apiKey.name),
        tool,
        failed,
        durationMs: Date.now() - started,
      });
    } catch {
      // Metering must never break a call.
    }
  }

  /**
   * Two callers reach this with a GET, and they want different things.
   *
   * An MCP client sends `Accept: text/event-stream` to open a notification
   * stream. This server pushes nothing — its tools answer and finish — so the
   * protocol's answer is 405, and a client that gets it carries on over POST.
   * Handing it a JSON document instead is the kind of thing that makes a client
   * report a broken server.
   *
   * A person in a browser gets the description: what lives here and how to
   * connect. Unauthenticated on purpose — a tool list is documentation, not
   * data.
   */
  @Get()
  @ApiOperation({ summary: 'What this MCP server is, and how to connect' })
  describe(@Req() request: any, @Res({ passthrough: true }) response: Response) {
    const accepts = String(request.headers?.accept || '');

    if (accepts.includes('text/event-stream')) {
      response.status(405);
      return {
        error: 'This server does not stream. Send JSON-RPC requests to this URL with POST.',
      };
    }

    return {
      name: 'soocify',
      version: '1.0.0',
      protocolVersion: PROTOCOL_VERSION,
      transport: 'http',
      authentication: 'Authorization: Bearer <your Soocify API key>',
      tools: this.mcpService.listTools().map((tool) => tool.name),
    };
  }

  @Post()
  // JSON-RPC answers 200, not 201: nothing was created at a URL, and some
  // clients treat anything but 200 on the transport as a failure.
  @HttpCode(200)
  @UseGuards(ApiKeyGuard)
  @ApiExcludeEndpoint() // JSON-RPC: one route, many methods. Swagger cannot describe it usefully.
  async rpc(@Req() request: any, @Body() body: JsonRpcRequest | JsonRpcRequest[]) {
    // A client may batch. Notifications (no id) get no reply, per JSON-RPC.
    if (Array.isArray(body)) {
      const replies = await Promise.all(body.map((entry) => this.handle(entry, request)));
      return replies.filter((reply) => reply !== null);
    }

    return this.handle(body, request);
  }

  private async handle(message: JsonRpcRequest, request: any): Promise<unknown | null> {
    const { id, method, params } = message || ({} as JsonRpcRequest);
    const isNotification = id === undefined || id === null;
    const started = Date.now();

    try {
      switch (method) {
        case 'initialize':
          this.meter(request, '(connect)', started, false);
          return this.reply(id, {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: {
              name: 'soocify',
              title: 'Soocify',
              version: '1.0.0',
              websiteUrl: SOOCIFY_URL,
              // Shown by clients that read server icons, instead of a guessed favicon.
              icons: [
                { src: `${SOOCIFY_URL}/icon-256.png`, mimeType: 'image/png', sizes: ['256x256'] },
                { src: `${SOOCIFY_URL}/favicon.svg`, mimeType: 'image/svg+xml', sizes: ['any'] },
              ],
            },
            instructions:
              'Soocify manages social media publishing. Call get_workspace for the workspace timezone (times without an offset are scheduled in it) and list_social_accounts to find the accounts to write for. create_post saves a draft; schedule_post arms a post to go out, so confirm time, text and accounts first. generate_caption, generate_image and generate_video spend AI credits; upload_media saves files you made (images, videos, slides) to the media library and uses storage. Media URLs from either can go into mediaUrls on a post.',
          });

        // Sent by the client once it is ready. Acknowledged by silence.
        case 'notifications/initialized':
          return null;

        case 'ping':
          return this.reply(id, {});

        case 'tools/list':
          return this.reply(id, { tools: this.mcpService.listTools() });

        case 'tools/call': {
          const result = await this.mcpService.callTool(
            params?.name,
            params?.arguments || {},
            {
              organizationId: request.user.organizationId,
              scopes: request.apiKey.scopes,
              createdById: request.apiKey.createdById,
              apiKeyId: request.apiKey.id,
              apiKeyName: request.apiKey.name,
            },
          );

          this.meter(request, String(params?.name || '(unknown)'), started, false);

          // MCP returns tool output as content blocks. JSON as text is what every
          // client can read; a model parses it perfectly well.
          return this.reply(id, {
            // Tool results often carry entities (a post with its accounts and
            // author); credentials on them must never reach the assistant.
            content: [{ type: 'text', text: JSON.stringify(redactSecrets(result), null, 2) }],
          });
        }

        default:
          if (isNotification) return null;
          return this.error(id, -32601, `Method not found: ${method}`);
      }
    } catch (error: any) {
      this.logger.warn(`[MCP] ${method} failed: ${error?.message}`);

      if (isNotification) return null;

      // A failing tool is reported as a result with isError, not as a transport
      // error: the model should see what went wrong and try something else,
      // rather than the client treating the connection as broken.
      if (method === 'tools/call') {
        this.meter(request, String(params?.name || '(unknown)'), started, true);
        return this.reply(id, {
          isError: true,
          content: [{ type: 'text', text: error?.message || 'That tool failed.' }],
        });
      }

      return this.error(id, -32603, error?.message || 'Internal error');
    }
  }

  private reply(id: string | number | null | undefined, result: unknown) {
    return { jsonrpc: '2.0', id: id ?? null, result };
  }

  private error(id: string | number | null | undefined, code: number, message: string) {
    return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
  }
}

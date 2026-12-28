import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AppModule } from '../../src/app.module';

/**
 * The self-hosted edition end to end, against a real Postgres and Redis:
 * sign up, use the workspace, mint an API key and drive the MCP server with it.
 * Needs a migrated, seeded database (`npm run migration:run && npm run seed:defaults`).
 */
describe('Self-hosted edition (e2e)', () => {
  let app: INestApplication;
  let http: any;
  let token: string;
  let apiKey: string;
  const stamp = Date.now();
  const email = `e2e-${stamp}@example.test`;
  const password = 'E2e-Passw0rd!';

  const auth = () => ({ Authorization: `Bearer ${token}` });
  const rpc = (body: object, key = apiKey) =>
    request(http).post('/api/v1/mcp').set('Authorization', `Bearer ${key}`).send(body);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    app.setGlobalPrefix('api/v1');
    await app.init();
    http = app.getHttpServer();
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('signup and session', () => {
    it('registers a workspace with every feature and no plan', async () => {
      const res = await request(http)
        .post('/api/v1/auth/register')
        .send({
          accountType: 'company',
          email,
          password,
          firstName: 'E2E',
          lastName: 'Tester',
          organizationName: `E2E Co ${stamp}`,
          organizationSlug: `e2e-co-${stamp}`,
          acceptedPrivacyPolicy: true,
          timezone: 'UTC',
        })
        .expect(201);
      const body = res.body.data ?? res.body;
      expect(body.accessToken).toEqual(expect.any(String));
      token = body.accessToken;
      expect(body.plan ?? null).toBeNull();
    });

    it('rejects a second signup with the same email', async () => {
      await request(http)
        .post('/api/v1/auth/register')
        .send({
          accountType: 'company',
          email,
          password,
          firstName: 'Again',
          lastName: 'Tester',
          organizationName: `E2E Dup ${stamp}`,
          organizationSlug: `e2e-dup-${stamp}`,
          acceptedPrivacyPolicy: true,
        })
        .expect((r) => expect([400, 409]).toContain(r.status));
    });

    it('allows two sign-ins in the same second (separate sessions)', async () => {
      const [a, b] = await Promise.all([
        request(http).post('/api/v1/auth/login').send({ email, password }),
        request(http).post('/api/v1/auth/login').send({ email, password }),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect((a.body.data ?? a.body).accessToken).not.toBe((b.body.data ?? b.body).accessToken);
    });

    it('refuses a wrong password', async () => {
      await request(http)
        .post('/api/v1/auth/login')
        .send({ email, password: 'not-the-password' })
        .expect(401);
    });

    it('returns the signed-in user', async () => {
      const res = await request(http).get('/api/v1/auth/me').set(auth()).expect(200);
      const user = res.body.data ?? res.body;
      expect(user.email).toBe(email);
    });

    it('refuses requests without a token', async () => {
      await request(http).get('/api/v1/posts').expect(401);
    });
  });

  describe('workspace', () => {
    let postId: string;

    it('reports unlimited AI credits', async () => {
      const res = await request(http).get('/api/v1/ai/credits').set(auth()).expect(200);
      expect(JSON.stringify(res.body)).toMatch(/unlimited/i);
    });

    it('creates, edits and lists a draft post', async () => {
      const created = await request(http)
        .post('/api/v1/posts')
        .set(auth())
        .send({ title: 'E2E draft', content: 'Hello from the e2e suite' })
        .expect(201);
      postId = (created.body.data ?? created.body).id;
      expect(postId).toEqual(expect.any(String));

      await request(http)
        .patch(`/api/v1/posts/${postId}`)
        .set(auth())
        .send({ content: 'Edited by the e2e suite' })
        .expect(200);

      const list = await request(http).get('/api/v1/posts').set(auth()).expect(200);
      expect(JSON.stringify(list.body)).toContain('Edited by the e2e suite');
    });

    it('rejects a post with no content', async () => {
      await request(http).post('/api/v1/posts').set(auth()).send({}).expect(400);
    });

    it('gives the owner the permissions the app needs', async () => {
      const res = await request(http)
        .get('/api/v1/permissions/my-permissions')
        .set(auth())
        .expect(200);
      const list = res.body.data ?? res.body;
      const granted = list.map((p: any) => `${p.resource}:${p.action}`);
      for (const p of ['posts:read', 'posts:write', 'analytics:read', 'competitors:read', 'developer:manage']) {
        expect(granted).toContain(p);
      }
    });

    it.each([
      '/api/v1/social-accounts',
      '/api/v1/content-categories',
      '/api/v1/inbox/threads',
      '/api/v1/media/library',
      '/api/v1/competitors',
      '/api/v1/users',
      '/api/v1/roles',
      '/api/v1/ads/settings',
      '/api/v1/organizations/current',
    ])('GET %s answers 200', async (path) => {
      await request(http).get(path).set(auth()).expect(200);
    });

    it.each(['/api/v1/subscription/my-plan', '/api/v1/marketplace/engagements', '/api/v1/billing/invoices'])(
      'hosted-only route %s does not exist',
      async (path) => {
        await request(http).get(path).set(auth()).expect(404);
      },
    );
  });

  describe('API keys and MCP', () => {
    it('creates an API key, shown once', async () => {
      const res = await request(http)
        .post('/api/v1/developer/keys')
        .set(auth())
        .send({ name: 'e2e', scopes: ['posts:read', 'posts:write'] })
        .expect(201);
      const body = res.body.data ?? res.body;
      apiKey = body.key ?? body.apiKey ?? body.plaintext;
      expect(apiKey).toEqual(expect.any(String));
    });

    it('refuses a write tool to a read-only key', async () => {
      const res = await request(http)
        .post('/api/v1/developer/keys')
        .set(auth())
        .send({ name: 'e2e-readonly' })
        .expect(201);
      const body = res.body.data ?? res.body;
      const readOnly = body.key ?? body.apiKey ?? body.plaintext;
      const call = await rpc(
        { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'create_post', arguments: { content: 'x' } } },
        readOnly,
      ).expect(200);
      expect(call.body.result.isError).toBe(true);
      expect(call.body.result.content[0].text).toMatch(/posts:write/);
    });

    it('describes itself to a browser without a key', async () => {
      const res = await request(http).get('/api/v1/mcp').expect(200);
      const body = res.body.data ?? res.body;
      expect(body.tools).toEqual(expect.arrayContaining(['list_posts', 'create_post']));
    });

    it('refuses JSON-RPC without a valid key', async () => {
      await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'sk_not_a_key').expect(401);
    });

    it('completes the MCP handshake', async () => {
      const res = await rpc({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } },
      }).expect(200);
      expect(res.body.result.serverInfo.name).toBe('soocify');
      expect(res.body.result.capabilities.tools).toBeDefined();
    });

    it('lists tools with input schemas', async () => {
      const res = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }).expect(200);
      const tools = res.body.result.tools;
      expect(tools.length).toBeGreaterThan(20);
      for (const tool of tools) {
        expect(tool.name).toEqual(expect.any(String));
        expect(tool.inputSchema?.type).toBe('object');
      }
    });

    it('creates a draft through a tool call, scoped to the key\'s workspace', async () => {
      const res = await rpc({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'create_post', arguments: { content: 'Drafted over MCP' } },
      }).expect(200);
      expect(res.body.error).toBeUndefined();
      expect(res.body.result.isError).toBeFalsy();

      const list = await rpc({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'list_posts', arguments: { status: 'draft' } },
      }).expect(200);
      expect(JSON.stringify(list.body.result)).toContain('Drafted over MCP');
    });

    it('answers an unknown method with a JSON-RPC error', async () => {
      const res = await rpc({ jsonrpc: '2.0', id: 5, method: 'no/such/method' }).expect(200);
      expect(res.body.error).toBeDefined();
    });
  });
});

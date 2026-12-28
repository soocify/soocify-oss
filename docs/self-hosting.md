# Self-hosting

Soocify needs **Postgres 16**, **Redis 7**, the **API** (NestJS, port 3001) and the
**web app** (Next.js, port 3000). Media goes to any S3-compatible bucket.

## Option A: Docker Compose

```bash
git clone <this repo> soocify && cd soocify
cp backend/.env.example backend/.env       # fill in the "Required" block
docker compose --env-file backend/.env up -d --build
```

Create the tables and default roles. Run this from your machine against the Postgres
port that Compose publishes; do it once, and again after every upgrade:

```bash
cd backend && npm install
DB_HOST=localhost npm run migration:run
DB_HOST=localhost npm run seed:defaults
```

Open http://localhost:3000/register and create your account. The first account
owns its workspace, and everyone else joins by invitation from **Users**.

`--env-file backend/.env` gives Compose the database password. The web app's
`NEXT_PUBLIC_*` values are compiled in at build time. To use a real domain, set
`NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SOCKET_URL` before `up --build`.

## Option B: Without Docker

```bash
# API
cd backend
npm install
npm run migration:run && npm run seed:defaults
npm run build && npm run start:prod          # node dist/src/main.js

# Web app
cd ../frontend
cp .env.example .env.local                   # NEXT_PUBLIC_API_URL etc.
npm install && npm run build && npm start    # port 3000
```

Run both under a process manager (systemd, pm2) or as containers.

## Production checklist

- **HTTPS** in front of both apps (Caddy, nginx, Traefik or a load balancer). Social
  networks only redirect to HTTPS callback URLs, and browser-based MCP connectors need
  HTTPS too.
- **WebSockets:** proxy `Upgrade` headers to the API (`/socket.io/`), so that live
  updates work.
- `API_URL`, `FRONTEND_URL` and `CORS_ORIGINS` set to the public URLs.
- `JWT_SECRET`, `JWT_REFRESH_SECRET` and `ENCRYPTION_KEY` set to long random values
  (`openssl rand -hex 32`). **Never change `ENCRYPTION_KEY` afterwards**: it encrypts
  the stored social-network tokens, so changing it means every channel must reconnect.
- SMTP configured, for invitations, password resets and email verification.
- An S3-compatible bucket with a public URL (`R2_*`) for media.
- Postgres backups. Redis holds only queues and caches.
- `NEXT_PUBLIC_PRIVACY_URL` and `NEXT_PUBLIC_TERMS_URL` pointing to your own policies.
  Meta, Google and TikTok require them before they approve your apps.

## Example Caddyfile

```
app.example.com {
	reverse_proxy localhost:3000
}

api.example.com {
	reverse_proxy localhost:3001
}
```

## Upgrading

```bash
git pull
docker compose --env-file backend/.env up -d --build
cd backend && DB_HOST=localhost npm run migration:run
```

Migrations run one transaction each, and only the new ones are applied.

## Background work

The API process itself runs the schedulers: publishing scheduled posts, refreshing
tokens, syncing analytics, and the inbox polling and webhook backstop. It needs no
separate worker. Run **one** API instance, or make sure only one runs the
schedulers.

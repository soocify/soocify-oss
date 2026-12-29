# Self-hosting

Soocify needs **Postgres 16**, the **Rust API** (`soocify-server`, port 3001) and the
**web app** (Next.js, port 3000). No Redis is required. Media goes to any S3-compatible
bucket (Cloudflare R2, MinIO, AWS S3) or local disk.

## Option A: Docker Compose

```bash
git clone https://github.com/soocify/soocify-oss.git soocify && cd soocify
cp backend/.env.example backend/.env       # fill in DB_*, JWT_*, ENCRYPTION_KEY, ADMIN_*
docker compose --env-file backend/.env up -d --build
```

Apply migrations and seed the initial workspace & admin user (idempotent — safe to re-run
after every upgrade):

```bash
docker compose --env-file backend/.env exec backend soocify-cli migrate
docker compose --env-file backend/.env exec backend soocify-cli seed
```

Open `http://localhost:3000/login` and sign in with the `ADMIN_EMAIL` and `ADMIN_PASSWORD`
you configured in `backend/.env` (defaults: `admin@soocify.local` / `ChangeMe123!`).
Teammates join by invitation from **Users**.

`--env-file backend/.env` gives Compose the database password. The web app's
`NEXT_PUBLIC_*` values are compiled in at build time. To use a real domain, set
`NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SOCKET_URL` before `up --build`.

## Option B: Without Docker

```bash
# API (Rust 1.88+)
cd backend
cp .env.example .env
cargo run --release -p soocify-cli -- migrate
cargo run --release -p soocify-cli -- seed
cargo run --release -p soocify-server        # port 3001

# Web app (Node 22 + Yarn)
cd ../frontend
cp .env.example .env.local                   # NEXT_PUBLIC_API_URL etc.
yarn install --frozen-lockfile && yarn build && yarn start   # port 3000
```

Run both under a process manager (systemd) or as containers.

## Production checklist

- **HTTPS** in front of both apps (Caddy, nginx, Traefik or a load balancer). Social
  networks only redirect to HTTPS callback URLs, and browser-based MCP connectors need
  HTTPS too.
- **WebSockets:** proxy `Upgrade` headers to the API (`/socket.io/`), so live updates work.
- `API_URL`, `FRONTEND_URL` and `CORS_ORIGINS` set to the public URLs.
- `JWT_SECRET`, `JWT_REFRESH_SECRET` and `ENCRYPTION_KEY` set to long random values
  (`openssl rand -hex 32`). **Never change `ENCRYPTION_KEY` afterwards**: it encrypts
  stored social-network OAuth tokens and AI provider keys at rest.
- SMTP configured (`SMTP_*`) for invitations, password resets, and notifications.
- An S3-compatible bucket with a public URL (`R2_*` or `S3_*`) for media.
- Regular Postgres backups.
- `NEXT_PUBLIC_PRIVACY_URL` and `NEXT_PUBLIC_TERMS_URL` pointing to your own policies.
  Meta, Google, and TikTok require them before approving your apps.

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
docker compose --env-file backend/.env exec backend soocify-cli migrate
```

Migrations run one transaction each, and only new numbered `.sql` files are applied.

## Background work

`soocify-server` runs its background schedulers in-process using Postgres advisory locks
(publishing scheduled posts, refreshing tokens, syncing analytics, polling inboxes,
processing RSS feeds and queues). On multi-replica deployments, advisory locks prevent
duplicate runs, or you can set `DISABLE_BACKGROUND_JOBS=true` on web-only replicas.

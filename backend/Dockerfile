# Backend image.
#
# Three stages so the runtime carries only what it needs to run: the built JS, the
# production dependencies, and the email templates. The previous single-stage copy
# of /app shipped the whole source tree, dev dependencies and a JDK — several
# hundred megabytes that never execute.

# ---- deps: production node_modules, cached on the lockfile alone -------------
FROM node:22.14.0-slim AS deps
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --production && cp -R node_modules /prod_modules
# The build needs dev dependencies too; installing over the same cache is cheaper
# than a second cold install.
RUN yarn install --frozen-lockfile

# ---- build ------------------------------------------------------------------
FROM node:22.14.0-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN yarn build

# ---- runtime ----------------------------------------------------------------
FROM node:22.14.0-slim AS runner
WORKDIR /app

ENV NODE_ENV=production

# Postgres client libraries for TypeORM, and curl for the healthcheck.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=deps /prod_modules ./node_modules
COPY --from=builder /app/dist ./dist
# Email templates are read from disk at run time, and the build copies them into
# dist; this is the fallback path MailService probes.
COPY --from=builder /app/pug ./pug
COPY package.json ./

# Migrations run from the compiled config, so ts-node is not needed at run time.
COPY --from=builder /app/typeorm.config.js* ./

# Uploads live on a volume; the directory has to exist for the first write.
RUN mkdir -p uploads && chown -R node:node /app

# Never root: a compromised process should not own the filesystem it runs on.
USER node

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3001/api/v1/system/health || exit 1

CMD ["node", "dist/src/main.js"]

# Frontend image.
#
# Built on Next's standalone output, which next.config already enables: it traces
# exactly the files the server needs and bundles a minimal node_modules. The
# previous image copied the whole build tree plus every dependency, which is
# roughly ten times the size for the same running app.

# ---- deps -------------------------------------------------------------------
FROM node:26.15.1-slim AS deps
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile

# ---- build ------------------------------------------------------------------
FROM node:26.15.1-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Next inlines NEXT_PUBLIC_* at build time, so the API address has to be present
# here rather than only in the runtime environment.
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
# The websocket address, for the same reason as the API address: Next inlines
# NEXT_PUBLIC_* at build time, so it cannot come from the server later. Without
# it the bundle keeps the localhost fallback in src/services/socket.ts and every
# visitor's browser tries to open a socket to their own machine — which is what
# makes Chrome ask to "access other devices on your local network".
ARG NEXT_PUBLIC_SOCKET_URL
ENV NEXT_PUBLIC_SOCKET_URL=$NEXT_PUBLIC_SOCKET_URL
ENV NEXT_TELEMETRY_DISABLED=1

RUN yarn build

# ---- runtime ----------------------------------------------------------------
FROM node:26.15.1-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

# Standalone carries its own trimmed node_modules; static and public are served
# from disk and are not included in the trace.
COPY --from=builder /app/public ./public
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/ || exit 1

CMD ["node", "server.js"]

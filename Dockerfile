# Multi-stage build of a small image. It builds for linux/arm64 and linux/amd64 alike (docker buildx --platform).
# At run time GizmoData Cloud runs it as uid 10001 with a read-only root file system and a writable /tmp: the
# server writes nowhere else (Next.js cache is linked to /tmp/next-cache, see scripts/start.mjs).

FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:26-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:26-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    HOME=/tmp
COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/scripts/start.mjs ./scripts/start.mjs
COPY --from=builder /app/lib/auth-settings.mjs ./lib/auth-settings.mjs
RUN ln -s /tmp/next-cache /app/.next/cache
# Shown in the About dialog when the platform doesn't set APP_COMMIT_SHA. Declared last so a new commit reuses
# every layer above.
ARG APP_COMMIT_SHA=unknown
ENV APP_COMMIT_SHA=$APP_COMMIT_SHA
USER 10001:10001
# 3000 serves the app; 9464 serves Prometheus metrics (GET /metrics) to GizmoData Cloud only, never routed.
EXPOSE 3000 9464
CMD ["node", "scripts/start.mjs"]

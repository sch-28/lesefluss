FROM node:22-alpine AS base
RUN corepack enable

FROM base AS deps
WORKDIR /app
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY patches/ ./patches/
COPY packages/ble-config/package.json ./packages/ble-config/
COPY packages/book-import/package.json ./packages/book-import/
COPY packages/core/package.json ./packages/core/
COPY packages/ui/package.json ./packages/ui/
COPY apps/web/package.json ./apps/web/
COPY apps/capacitor/package.json ./apps/capacitor/
RUN pnpm install --frozen-lockfile

FROM deps AS build
ARG VITE_SENTRY_DSN=
ENV VITE_SENTRY_DSN=$VITE_SENTRY_DSN
# The /app CSP names the bucket's host; no keys at build.
ARG S3_ENDPOINT=
ARG S3_REGION=
ARG S3_BUCKET=
ARG S3_ADDRESSING=
ARG R2_ACCOUNT_ID=
ARG R2_BUCKET=
# The embedded app talks to this catalog, and the CSP allows exactly this host.
ARG CATALOG_URL=https://catalog.lesefluss.app
COPY packages/ ./packages/
COPY apps/capacitor/ ./apps/capacitor/
COPY apps/web/ ./apps/web/
# Copy sql-wasm.wasm into capacitor public/ (gitignored, needs setup)
RUN cd apps/capacitor && node scripts/setup-web.mjs
# Build capacitor web embed → apps/web/public/app/
RUN cd apps/capacitor && WEB_BUILD=1 VITE_SYNC_URL="" VITE_CATALOG_URL="$CATALOG_URL" VITE_WEB_BUILD=true pnpm build
RUN rm -rf apps/web/public/app && cp -r apps/capacitor/dist apps/web/public/app
# Build web app (includes embedded capacitor build in public/app/)
RUN pnpm --filter @lesefluss/web build
# The build traces sharp's glibc and musl packages; Alpine loads only the musl ones.
RUN find apps/web/.output/server/node_modules/@img -mindepth 1 -maxdepth 1 -name '*-linux-*' -exec rm -rf {} + \
	&& ls apps/web/.output/server/node_modules/@img | grep -q -- '^sharp-linuxmusl-' \
	&& ls apps/web/.output/server/node_modules/@img | grep -q -- '^sharp-libvips-linuxmusl-'

FROM base AS runner
WORKDIR /app
COPY --from=build /app/apps/web/.output ./.output
# Drizzle config + generated migrations for drizzle-kit migrate at startup
COPY --from=build /app/apps/web/drizzle.config.ts ./drizzle.config.ts
COPY --from=build /app/apps/web/drizzle ./drizzle
RUN npm install --no-save drizzle-kit drizzle-orm pg
COPY apps/web/scripts/entrypoint.sh ./entrypoint.sh
RUN chmod +x entrypoint.sh
EXPOSE 3000
# Start period covers the migrations the entrypoint runs first.
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
	CMD wget -qO /dev/null http://127.0.0.1:3000/api/health || exit 1
ENTRYPOINT ["./entrypoint.sh"]

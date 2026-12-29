FROM node:26-alpine AS deps
RUN npm install -g pnpm@12.31.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/

# The interface becomes plain files; none of its packages end up in the final image.
FROM deps AS web
RUN pnpm install --frozen-lockfile --filter "@podkiln/web..."
COPY tsconfig.json ./
COPY packages/shared packages/shared
COPY packages/web packages/web
# The wiki is part of the interface.
COPY docs docs
RUN pnpm build

FROM deps AS server
RUN pnpm install --frozen-lockfile --prod --filter "@podkiln/server..."

FROM node:26-alpine
WORKDIR /app
LABEL org.opencontainers.image.title=podkiln
ENV NODE_ENV=production
COPY --from=server /app ./
COPY packages/shared packages/shared
COPY packages/server packages/server
COPY --from=web /app/packages/web/dist packages/web/dist
USER node
EXPOSE 7070
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD wget -qO- http://127.0.0.1:7070/healthz || exit 1
CMD ["node", "packages/server/src/main.ts"]

FROM node:26-alpine AS deps
RUN npm install -g pnpm@12.31.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY packages/server/package.json packages/server/
RUN pnpm install --frozen-lockfile --prod

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app ./
COPY packages/shared packages/shared
COPY packages/server packages/server
USER node
EXPOSE 7070
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD wget -qO- http://127.0.0.1:7070/healthz || exit 1
CMD ["node", "packages/server/src/main.ts"]

FROM node:22.23.2-bookworm-slim AS build
WORKDIR /source
RUN npm install --global pnpm@11.20.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig*.json ./
COPY apps ./apps
COPY packages ./packages
COPY vendor ./vendor
COPY patches ./patches
COPY server ./server
COPY scripts ./scripts
RUN pnpm install --frozen-lockfile && pnpm build
# esbuild leaves ws external. Dereference pnpm's workspace link for the runtime image.
RUN cp -RL node_modules/ws /ws

FROM node:22.23.2-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 FRIDAY_DB=.data/messages.db
WORKDIR /app
RUN install -d -m 0700 -o node -g node /app/.data
COPY --from=build /source/dist/chat.mjs ./dist/chat.mjs
COPY --from=build /source/apps/pwa/dist ./apps/pwa/dist
COPY --from=build /ws ./node_modules/ws
USER node
EXPOSE 8080
CMD ["node", "dist/chat.mjs"]

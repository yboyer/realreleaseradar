FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS deps
RUN apk add --no-cache jq
WORKDIR /app
COPY package.json /tmp/
COPY pnpm-lock.yaml pnpm-workspace.yaml /app/
RUN jq 'del(.version)' < /tmp/package.json > /app/package.json

FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS production-deps
WORKDIR /app
RUN apk --no-cache add python3 make build-base
COPY --from=deps /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml /app/
RUN npm install --global "$(node -p "require('./package.json').packageManager")"
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
EXPOSE 3000
ENV NODE_ENV=production
WORKDIR /app
RUN apk --no-cache add curl
COPY --from=production-deps /app/node_modules /app/node_modules
COPY --chown=0:0 package.json ./
COPY --chown=0:0 --chmod=u=rwX,go=rX src ./src
COPY --chown=0:0 .github/large.jpg ./.github/large.jpg
# Existing deployments mount their database at this path.
RUN mkdir -p /app/apps/backend/users/dbs \
    && chown node:node /app/apps/backend/users/dbs \
    && chmod 0700 /app/apps/backend/users/dbs \
    && ln -s /app/apps/backend/users/dbs /app/src/users/dbs
VOLUME ["/app/apps/backend/users/dbs"]
USER node
CMD ["node", "src/index.ts"]

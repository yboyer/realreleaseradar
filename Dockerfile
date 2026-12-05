FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS deps
RUN apk add --no-cache jq
WORKDIR /app
COPY package.json /tmp/
COPY pnpm-lock.yaml pnpm-workspace.yaml /app/
RUN jq 'del(.version)' < /tmp/package.json > /app/package.json

FROM node:26.14.0-alpine@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f AS production-deps
WORKDIR /app
RUN apk --no-cache add python3 make build-base
COPY --from=deps /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml /app/
RUN npm install --global "$(node -p "require('./package.json').packageManager")"
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:26.14.0-alpine@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f
EXPOSE 3000
ENV NODE_ENV=production
WORKDIR /app
RUN apk --no-cache add curl
COPY --from=production-deps /app/node_modules /app/node_modules
COPY package.json ./
COPY --chown=node:node src ./src
COPY .github/large.jpg ./.github/large.jpg
# Existing deployments mount their database at this path.
RUN mkdir -p /app/apps/backend/users/dbs \
    && chown node:node /app/apps/backend/users/dbs \
    && ln -s /app/apps/backend/users/dbs /app/src/users/dbs
VOLUME ["/app/apps/backend/users/dbs"]
USER node
CMD ["node", "src/index.ts"]

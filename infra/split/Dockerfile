# syntax=docker/dockerfile:1
# The back end of the free split demo (infra/split/start.mts): core, the agent, the fake wallets and their relay in
# one container, for a host that gives one free service (Render). Build context is the repository root:
#   docker build -f infra/split/Dockerfile .
# Demo only, never in production.

FROM node:24-alpine
# psql: the demo seed backdates the sales straight in the database.
RUN apk add --no-cache postgresql-client && npm install -g pnpm@10.34.9
ENV PNPM_HOME=/pnpm REPO_ROOT=/repo
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter "@selly/core..." --filter "@selly/agent..."
RUN pnpm --filter @selly/core build && pnpm --filter @selly/agent build
# Next to the fake wallets' script, so it resolves the same workspace packages.
RUN cp infra/split/start.mts apps/core/scripts/split-start.mts
# Core and the agent listen inside the container only: start.mts is the one way in.
ENV NODE_ENV=production MIGRATIONS_DIR=/repo/packages/db/migrations CORE_PORT=4000 AGENT_PORT=4100 \
    CORE_HOST=127.0.0.1 AGENT_HOST=127.0.0.1 TESTWALLET_HOST=127.0.0.1 \
    CORE_URL=http://127.0.0.1:4000 AGENT_URL=http://127.0.0.1:4100
USER node
CMD ["apps/core/node_modules/.bin/tsx", "apps/core/scripts/split-start.mts"]

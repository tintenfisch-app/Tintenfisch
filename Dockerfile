FROM node:24-bookworm-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
RUN curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --target wasm32-unknown-unknown
ENV PATH=/root/.cargo/bin:$PATH
RUN corepack enable

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack install && pnpm install --frozen-lockfile

COPY engine/Cargo.toml engine/Cargo.lock engine/rustfmt.toml engine/
COPY engine/.cargo engine/.cargo
COPY engine/core engine/core
COPY engine/wasm/Cargo.toml engine/wasm/
COPY engine/wasm/src engine/wasm/src
RUN pnpm exec wasm-pack build engine/wasm --target web

COPY index.html vite.config.ts tsconfig.json tsconfig.app.json tsconfig.test.json tsconfig.node.json ./
COPY scripts scripts
COPY src src
COPY public public

ARG VITE_MCP_ENABLED=true
ARG VITE_MCP_PORT=4175
ENV VITE_MCP_ENABLED=$VITE_MCP_ENABLED
ENV VITE_MCP_PORT=$VITE_MCP_PORT
RUN pnpm exec tsc -p tsconfig.app.json --noEmit && pnpm exec tsc -p tsconfig.node.json --noEmit && pnpm exec vite build

FROM nginx:1.29-alpine
RUN apk add --no-cache nodejs

COPY --from=build /app/dist /usr/share/nginx/html
COPY mcp/server.mjs /app/mcp/server.mjs
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

ENV TINTENFISCH_MCP_HOST=0.0.0.0
ENV TINTENFISCH_MCP_PORT=4175
ENV TINTENFISCH_MCP_KEEP_ALIVE=1

EXPOSE 80 4175

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:80/ && wget -q -O /dev/null http://127.0.0.1:4175/health || exit 1

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]

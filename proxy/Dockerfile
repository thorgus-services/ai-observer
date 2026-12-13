FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-fund --no-audit
COPY server.mjs lens.mjs context.mjs ./
ENV LISTEN=0.0.0.0:4317 COLLECTOR_TARGET=otel-collector:4317 REPOS_ROOT=/repos
EXPOSE 4317
CMD ["node", "server.mjs"]
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund && mkdir -p /build && chown node:node /build
COPY build.mjs policy.mjs server.mjs ./
USER node
ENV BUILD_ROOT=/build
EXPOSE 8080
CMD ["node", "/app/server.mjs"]

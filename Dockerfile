# syntax=docker/dockerfile:1
# Poker Pros — one image with the built Angular app + the Node/Socket.IO server.
# Works on Oracle's Arm (Ampere A1) servers and on regular x86 machines.

# ---------- build stage: install everything and build the Angular client ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app

# Install dependencies first (cached unless package.json files change).
# The root "postinstall" also installs the server's dependencies.
COPY package.json ./
COPY server/package.json server/
RUN npm install --include=dev --no-audit --no-fund

COPY . .
RUN npm run build

# ---------- runtime stage: only what the server needs ----------
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app

COPY --from=build /app/server/package.json server/package.json
COPY --from=build /app/server/tsconfig.json server/tsconfig.json
COPY --from=build /app/server/node_modules server/node_modules
COPY --from=build /app/server/src server/src
# The server shares the game engine and message types with the client.
COPY --from=build /app/src/app/poker src/app/poker
COPY --from=build /app/dist dist

USER node
WORKDIR /app/server
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/tsx", "src/index.ts"]

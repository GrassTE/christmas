# syntax=docker/dockerfile:1.7

# ---------- dependencies (including dev tooling for the build) ----------
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---------- build frontend + compile backend ----------
FROM node:24-alpine AS build
WORKDIR /app
ENV NODE_ENV=development
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY web ./web
COPY server ./server
RUN npm run build

# ---------- production runtime ----------
FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    APP_CONFIG_PATH=/app/config/app.json \
    MIGRATIONS_DIR=/app/migrations \
    STATIC_DIR=/app/dist/web

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY migrations ./migrations

# Config is mounted read-only at runtime (compose.yaml mounts ./config).
# Never bake config/app.json into the image: it contains the DB password,
# admin credentials and encryptionKey. Creating the directory also lets the
# image build from a clean checkout where the gitignored config file is absent.
RUN mkdir -p /app/config && chown 1000:1000 /app/config

# The official node image ships an unprivileged uid/gid 1000 ("node").
USER 1000:1000

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

CMD ["node", "dist/server/index.js"]

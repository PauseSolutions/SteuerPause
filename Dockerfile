# Steuer-Pause Zeit – Container für Coolify / jeden Docker-Host
# Baut Frontend + Server und startet nur einen schlanken Node-Prozess (Port 3000).
#   docker build -t steuer-pause-zeit .

# ---- 1) Bauen ---------------------------------------------------------------
FROM public.ecr.aws/docker/library/node:22-bookworm-slim AS build
# Speicher begrenzen: kleine Server (4 GB) sollen beim Bauen nicht in den Swap-/Cache-Strudel geraten
ENV NODE_OPTIONS=--max-old-space-size=1536
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --no-audit --no-fund
COPY shared shared
COPY server server
COPY web web
RUN npm run build

# ---- 2) Nur Laufzeit-Abhängigkeiten des Servers -----------------------------
FROM public.ecr.aws/docker/library/node:22-bookworm-slim AS deps
WORKDIR /app
# Absichtlich erst nach dem Build-Schritt (statt parallel dazu): zwei gleichzeitige npm-Installationen und Builds sprengen kleine Server
COPY --from=build /app/package.json /tmp/after-build.json
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --no-audit --no-fund --omit=dev --workspace server --include-workspace-root=false && npm cache clean --force

# ---- 3) Laufzeit ------------------------------------------------------------
FROM public.ecr.aws/docker/library/node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    APP_TIMEZONE=Europe/Berlin \
    PGLITE_DIR=/data/pglite
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/server/drizzle server/drizzle
COPY --from=build /app/server/assets server/assets
COPY --from=build /app/web/dist web/dist
COPY server/package.json server/
COPY package.json .
# /data: nur relevant, wenn keine DATABASE_URL gesetzt ist (eingebettete Datenbank) – dann als Volume einbinden
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Beim Start: Datenbank-Migrationen (automatisch im Server), beim allerersten Start den Admin anlegen, dann Server starten
CMD ["sh", "-c", "node server/dist/seed.js && exec node server/dist/index.js"]

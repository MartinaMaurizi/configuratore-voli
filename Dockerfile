# Configuratore voli.
# Versione dell'immagine base fissata: la aggiorna Dependabot con una pull request, che passa da CI e scansione.
# Debian 13 (trixie): in Debian 12 alcune vulnerabilità di glibc non verranno corrette (docs/sicurezza).

# ── build: dipendenze complete e compilazione TypeScript ──
FROM node:26.14.0-trixie-slim AS build
WORKDIR /srv
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# ── dipendenze di produzione, installate con npm in uno stadio a parte ──
FROM node:26.14.0-trixie-slim AS deps
WORKDIR /srv
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ── immagine finale: solo Node, dipendenze di produzione e codice compilato ──
FROM node:26.14.0-trixie-slim
ENV NODE_ENV=production
# aggiornamenti di sicurezza del sistema; npm, npx e corepack servono solo a installare, non a eseguire l'app:
# toglierli riduce la superficie d'attacco (npm porta con sé ~140 pacchetti)
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
WORKDIR /srv
COPY --from=deps /srv/node_modules ./node_modules
COPY package.json ./
COPY --from=build /srv/dist ./dist
COPY drizzle ./drizzle
COPY public ./public
EXPOSE 8090
USER node
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s CMD node -e "fetch('http://127.0.0.1:8090/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]

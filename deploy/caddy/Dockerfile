# Caddy (bilanciatore dell'app) con gli aggiornamenti di sicurezza di Alpine applicati.
# Versione fissata: la aggiorna Dependabot con una pull request verificata da CI e scansione.
FROM caddy:2.11.9-alpine
RUN apk upgrade --no-cache
COPY Caddyfile /etc/caddy/Caddyfile

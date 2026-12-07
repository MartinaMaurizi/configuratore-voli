#!/bin/bash
# Avvio di Keycloak in docker compose (e controllo di salute con l'argomento "pronto").
set -euo pipefail

if [ "${1:-}" = "pronto" ]; then
  # niente curl nell'immagine: richiesta HTTP a mano sulla porta di gestione (9000)
  exec 3<>/dev/tcp/127.0.0.1/9000
  printf 'GET /health/ready HTTP/1.0\r\n\r\n' >&3
  grep -q '"UP"' <&3
  exit
fi

# il realm usa questi valori al posto dei segnaposto ${...}: se ne manca uno, meglio non partire
for v in KEYCLOAK_CLIENT_SECRET KC_BOOTSTRAP_ADMIN_PASSWORD KC_PASSWORD_GIULIA KC_PASSWORD_PAOLO KC_PASSWORD_SARA KEYCLOAK_APP_URL; do
  if [ -z "${!v:-}" ]; then
    echo "manca $v in .env (vedi .env.example)" >&2
    exit 1
  fi
done

exec /opt/keycloak/bin/kc.sh start-dev --import-realm

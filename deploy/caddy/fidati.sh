#!/usr/bin/env bash
# Fa fidare il tuo utente del Mac della CA privata di Caddy (tls internal), così https://voli.localhost:8443 non dà
# avvisi in Chrome e Safari.
#
#   bash deploy/caddy/fidati.sh          aggiunge il certificato radice al TUO portachiavi (login), solo per SSL
#   bash deploy/caddy/fidati.sh togli    lo toglie
#
# Niente sudo: la password la chiede macOS con la sua finestra, e la fiducia vale solo per questo utente.
# Si copia solo il certificato radice (pubblico). La sua chiave privata resta nel volume caddy_data: chi la ottiene
# può firmare certificati che il tuo utente accetta per qualunque sito, quindi il volume non si copia altrove e, quando
# non serve più, si toglie la fiducia e si cancella il volume (docker compose down -v).
set -euo pipefail
cd "$(dirname "$0")/../.."

FILE=.data/caddy-root.crt
PORTACHIAVI="$HOME/Library/Keychains/login.keychain-db"

if [ "${1:-}" = "togli" ]; then
  [ -f "$FILE" ] && security remove-trusted-cert "$FILE" 2>/dev/null || true
  security delete-certificate -c "Caddy Local Authority" "$PORTACHIAVI"
  echo "Fiducia tolta: il browser torna ad avvisare."
  exit 0
fi

mkdir -p .data
docker compose cp lb:/data/caddy/pki/authorities/local/root.crt "$FILE"
openssl x509 -in "$FILE" -noout -subject -enddate
echo "macOS ora chiede la password del Mac in una finestra (Impostazioni di attendibilità dei certificati)…"
security add-trusted-cert -r trustRoot -p ssl -k "$PORTACHIAVI" "$FILE"
echo "Fatto: chiudi Chrome del tutto (Cmd+Q), riaprilo e vai su https://voli.localhost:8443"

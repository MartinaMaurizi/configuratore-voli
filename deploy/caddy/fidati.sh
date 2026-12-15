#!/usr/bin/env bash
# Fa fidare questo Mac della CA privata di Caddy (tls internal), così https://voli.localhost:8443 non dà avvisi.
#
#   bash deploy/caddy/fidati.sh          aggiunge il certificato radice al portachiavi di sistema (chiede la password)
#   bash deploy/caddy/fidati.sh togli    lo toglie
#
# Si copia solo il certificato radice (pubblico). La sua chiave privata resta nel volume caddy_data: chi la ottiene
# può firmare certificati che questo Mac accetta per qualunque sito, quindi il volume non si copia altrove e, quando
# non serve più, si toglie la fiducia e si cancella il volume (docker compose down -v).
set -euo pipefail
cd "$(dirname "$0")/../.."

FILE=.data/caddy-root.crt
NOME="Caddy Local Authority"

if [ "${1:-}" = "togli" ]; then
  sudo security delete-certificate -c "$NOME" /Library/Keychains/System.keychain
  echo "Fiducia tolta: il browser torna ad avvisare."
  exit 0
fi

mkdir -p .data
docker compose cp lb:/data/caddy/pki/authorities/local/root.crt "$FILE"
openssl x509 -in "$FILE" -noout -subject -enddate
sudo security add-trusted-cert -d -r trustRoot -p ssl -k /Library/Keychains/System.keychain "$FILE"
echo "Fatto: riapri il browser su https://voli.localhost:8443"

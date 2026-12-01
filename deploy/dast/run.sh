#!/bin/bash
# Scansione DAST con OWASP ZAP sull'app in esecuzione.
#
#   bash deploy/dast/run.sh            scansione passiva (baseline): osserva risposte, intestazioni, cookie
#   bash deploy/dast/run.sh full       scansione attiva: prova attacchi (XSS, SQL injection, path traversal…)
#
# Avvia l'ambiente di deploy/dast/compose.yml, registra un utente di prova e passa a ZAP il suo cookie di sessione:
# così vengono scansionate anche le pagine riservate. Rapporti in deploy/dast/report/ (HTML, JSON, Markdown).
# Esce con errore se ZAP trova problemi classificati FAIL in rules.tsv. Alla fine spegne e cancella l'ambiente.
set -euo pipefail
MODO=${1:-baseline}
cd "$(dirname "$0")"
PROGETTO=voli-dast
export APP_SECRET; APP_SECRET=$(openssl rand -base64 48)
dc() { docker compose -p "$PROGETTO" "$@"; }
trap 'dc down -v --remove-orphans >/dev/null 2>&1 || true' EXIT

echo ">> ambiente di prova"
dc up -d --build --wait app

echo ">> utente di prova e sessione"
COOKIE=$(dc exec -T app node --input-type=module -e '
  const r = await fetch("http://127.0.0.1:8090/auth/password/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "ZAP", email: "zap@example.com", password: crypto.randomUUID() }) });
  if (r.status !== 201) { console.error("registrazione fallita", r.status, await r.text()); process.exit(1); }
  const c = r.headers.getSetCookie().find((x) => x.startsWith("voli_session="));
  process.stdout.write(c.split(";")[0]);')
[ -n "$COOKIE" ] || { echo "nessun cookie di sessione"; exit 1; }

rm -rf report && mkdir -p report && chmod 777 report
cp rules.tsv report/rules.tsv

# ZAP aggiunge il cookie a ogni richiesta (regola "replacer"): scansione da utente collegato
SESSIONE="-config replacer.full_list(0).description=sessione -config replacer.full_list(0).enabled=true \
-config replacer.full_list(0).matchtype=REQ_HEADER -config replacer.full_list(0).matchstr=Cookie \
-config replacer.full_list(0).regex=false -config replacer.full_list(0).replacement=$COOKIE"

if [ "$MODO" = full ]; then
  SCRIPT=zap-full-scan.py; EXTRA="-m 3 -z \"$SESSIONE -config scanner.maxScanDurationInMins=20\""
else
  SCRIPT=zap-baseline.py; EXTRA="-m 2 -z \"$SESSIONE\""
fi

echo ">> ZAP ($MODO)"
set +e
eval dc --profile scansione run --rm --no-deps zap \
  $SCRIPT -t http://app:8090/ -c rules.tsv -I -r zap.html -J zap.json -w zap.md $EXTRA
ESITO=$?
set -e
rm -f report/rules.tsv
echo ">> rapporto: deploy/dast/report/zap.html (uscita ZAP $ESITO: 0 ok, 1 problemi FAIL)"
exit $ESITO

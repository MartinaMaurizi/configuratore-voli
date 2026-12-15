#!/bin/bash
# Prova di failover del database (docker compose acceso):
#   bash deploy/failover-demo.sh
# Scrive una riga numerata ogni 0,2 s passando da HAProxy e intanto interroga l'app; dopo 8 s spegne di colpo
# (docker kill) il primario PostgreSQL. Alla fine: quanto è durata l'interruzione, chi è il nuovo primario e se tutte
# le scritture confermate ci sono ancora (con la replica sincrona: sì). Il vecchio primario resta spento: si
# riaccende con `docker start configuratore-voli-<nodo>-1` e torna da solo come replica.
set -u
export PATH="/usr/local/bin:$PATH"
cd "$(dirname "$0")/.." && mkdir -p .data
patroni() { docker compose exec -T pg1 /opt/patroni/bin/patronictl -c /etc/patroni/patroni.yml "$@" 2>/dev/null || docker compose exec -T pg2 /opt/patroni/bin/patronictl -c /etc/patroni/patroni.yml "$@"; }
leader() { patroni list -f json | python3 -c "import json,sys; print([m['Member'] for m in json.load(sys.stdin) if m['Role']=='Leader'][0])"; }
now() { python3 -c 'import time; print(f"{time.time():.2f}")'; }

LEADER=$(leader); OTHER=$([ "$LEADER" = pg1 ] && echo pg2 || echo pg1)
echo "primario: $LEADER · replica: $OTHER"
docker compose exec -T -e PGPASSWORD=voli $OTHER psql -h haproxy -U voli -d voli -qc "drop table if exists ha_test; create table ha_test(n int primary key)"

NET=configuratore-voli_default
docker run --rm --network $NET -e PGPASSWORD=voli postgres:16-bookworm bash -c '
  for i in $(seq 1 150); do
    if psql -h haproxy -U voli -d voli -qAt -c "insert into ha_test(n) values ($i)" >/dev/null 2>&1; then r=ok; else r=err; fi
    echo "$(date +%s.%N | cut -c1-13) $r $i"; sleep 0.2
  done' > .data/writes.log 2>&1 &
W=$!
( for i in $(seq 1 140); do echo "$(python3 -c 'import time; print(f"{time.time():.2f}")') $(curl -sk -m 3 -o /dev/null -w '%{http_code}' https://voli.localhost:8443/api/health)"; sleep 0.2; done ) > .data/health.log &
H=$!
sleep 8
K=$(now); echo ">>> docker kill $LEADER"
docker kill configuratore-voli-$LEADER-1 >/dev/null
wait $W $H

echo "--- scritture (una ogni 0,2 s)"
echo "confermate: $(grep -c ' ok ' .data/writes.log) · fallite: $(grep -c ' err ' .data/writes.log)"
python3 - "$K" <<'PY'
import sys
k=float(sys.argv[1]); rows=[l.split() for l in open('.data/writes.log') if l.strip()]
errs=[float(t) for t,r,_ in rows if r=='err']
if errs:
    first=min(errs); back=min((float(t) for t,r,_ in rows if r=='ok' and float(t)>first), default=None)
    # orari delle scritture presi nel container (orologio della VM di Docker, può essere sfasato): conta la durata
    print(f"interruzione delle scritture: {back-first:.1f} s" if back else "scritture mai riprese")
h=[l.split() for l in open('.data/health.log') if l.strip()]
bad=[float(t) for t,c in h if c!='200']
print(f"app /api/health: {len(h)-len(bad)} risposte 200, {len(bad)} non 200" + (f" (da {min(bad)-k:+.1f} s a {max(bad)-k:+.1f} s)" if bad else ""))
PY
OK_N=$(grep ' ok ' .data/writes.log | awk '{print $3}' | sort -n | tr '\n' ',' | sed 's/,$//')
NEW=$(leader); echo "--- nuovo primario: $NEW"
PRESENT=$(docker compose exec -T -e PGPASSWORD=voli $NEW psql -h haproxy -U voli -d voli -qAt -c "select count(*) from ha_test where n in ($OK_N)")
echo "scritture confermate presenti nel database: $PRESENT su $(grep -c ' ok ' .data/writes.log)"
patroni list | tail -4
docker compose exec -T -e PGPASSWORD=voli $NEW psql -h haproxy -U voli -d voli -qc "drop table ha_test"
rm -f .data/writes.log .data/health.log
echo "per riaccendere il vecchio primario: docker start configuratore-voli-$LEADER-1"

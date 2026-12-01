# PostgreSQL 16 gestito da Patroni (failover automatico; stato del cluster in etcd).
# Versione dell'immagine base fissata: la aggiorna Dependabot con una pull request, che passa da CI e scansione.
# Debian 13 (trixie): in Debian 12 alcune vulnerabilità (glibc, libxml2, sqlite) non verranno corrette.
FROM postgres:16.16-trixie
# - aggiornamenti di sicurezza del sistema
# - gosu serve solo all'entrypoint originale dell'immagine, che qui non si usa (parte Patroni): è compilato con una
#   versione di Go con vulnerabilità note, quindi si toglie
# - venv di Patroni con pip e setuptools aggiornati (quelli inclusi da Debian hanno vulnerabilità note)
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends python3 python3-venv \
 && rm -rf /var/lib/apt/lists/* /usr/local/bin/gosu \
 && python3 -m venv /opt/patroni \
 && /opt/patroni/bin/pip install --no-cache-dir --upgrade pip setuptools \
 && /opt/patroni/bin/pip install --no-cache-dir "patroni[etcd3]==4.1.5" "psycopg2-binary==2.9.13"
COPY patroni.yml post_bootstrap.sh /etc/patroni/
RUN chmod 755 /etc/patroni/post_bootstrap.sh
USER postgres
EXPOSE 5432 8008
ENTRYPOINT ["/opt/patroni/bin/patroni", "/etc/patroni/patroni.yml"]

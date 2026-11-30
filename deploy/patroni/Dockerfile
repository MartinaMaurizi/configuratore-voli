# PostgreSQL 16 gestito da Patroni (failover automatico; stato del cluster in etcd).
FROM postgres:16-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/patroni \
 && /opt/patroni/bin/pip install --no-cache-dir "patroni[etcd3]==4.1.5" "psycopg2-binary==2.9.13"
COPY patroni.yml post_bootstrap.sh /etc/patroni/
RUN chmod 755 /etc/patroni/post_bootstrap.sh
USER postgres
EXPOSE 5432 8008
ENTRYPOINT ["/opt/patroni/bin/patroni", "/etc/patroni/patroni.yml"]

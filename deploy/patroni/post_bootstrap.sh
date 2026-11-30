#!/bin/sh
# Eseguito da Patroni una sola volta, sul primo primario, dopo initdb: utente e database dell'app.
# $1 = stringa di connessione come superuser.
set -eu
psql "$1" -v ON_ERROR_STOP=1 -v pw="$APP_DB_PASSWORD" <<'SQL'
CREATE ROLE voli LOGIN PASSWORD :'pw';
CREATE DATABASE voli OWNER voli;
SQL

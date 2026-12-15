# Inventario CPE e vulnerabilità

Data: **1 dicembre 2026** · Database vulnerabilità Grype del 01/12/2026 (NVD, GitHub Advisory, sicurezza Debian/Alpine).

## Metodo

| Passo | Strumento | Cosa produce |
|---|---|---|
| Inventario (SBOM) | [Syft](https://github.com/anchore/syft) v1.57.2 | elenco di ogni componente con versione e **CPE**, in CycloneDX e formato Syft |
| Vulnerabilità | [Grype](https://github.com/anchore/grype) v0.122.0 | CVE/GHSA per componente, gravità, versione che corregge |
| Controllo incrociato npm | `npm audit` | vulnerabilità delle 283 dipendenze npm (anche di sviluppo) |

Analizzati: il codice del progetto e le **5 immagini Docker in uso** (app, PostgreSQL + Patroni, Caddy, HAProxy, etcd),
per circa **1.030 componenti**. Per ripetere l'analisi:

```bash
OUT=.data/security; mkdir -p $OUT
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v $PWD/$OUT:/out anchore/syft:v1.57.2 \
  docker:configuratore-voli-app:latest -o syft-json=/out/app.syft.json -o cyclonedx-json=/out/app.cdx.json
docker run --rm -v grype-db:/db -e GRYPE_DB_CACHE_DIR=/db -v $PWD/$OUT:/out anchore/grype:v0.122.0 sbom:/out/app.syft.json
npm audit
```

## Inventario dei componenti principali

CPE 2.3 come generate da Syft; per i prodotti registrati nel dizionario NVD è indicata anche la forma ufficiale.

| Livello | Componente | Versione | CPE |
|---|---|---|---|
| Runtime app | Node.js | 26.14.0 | `cpe:2.3:a:nodejs:node.js:26.14.0:*:*:*:*:*:*:*` |
| Libreria | Fastify | 5.12.8 | `cpe:2.3:a:fastify:fastify:5.12.8:*:*:*:*:node.js:*:*` |
| Libreria | @fastify/secure-session | 8.4.2 | `cpe:2.3:a:\@fastify\/secure-session:\@fastify\/secure-session:8.4.2:*:*:*:*:*:*:*` |
| Libreria | @fastify/static | 11.0.0 | `cpe:2.3:a:\@fastify\/static:\@fastify\/static:11.0.0:*:*:*:*:*:*:*` |
| Libreria | drizzle-orm | 0.45.4 | `cpe:2.3:a:drizzle:drizzle:0.45.4:*:*:*:*:node.js:*:*` |
| Libreria | pg (node-postgres) | 8.23.1 | `cpe:2.3:a:node-postgres:pg:8.23.1:*:*:*:*:node.js:*:*` |
| Libreria | openid-client | 6.9.1 | `cpe:2.3:a:openid-client:openid-client:6.9.1:*:*:*:*:*:*:*` |
| Libreria | zod | 4.6.7 | `cpe:2.3:a:zod:zod:4.6.7:*:*:*:*:*:*:*` |
| Libreria | @electric-sql/pglite | 0.6.1 | `cpe:2.3:a:\@electric-sql\/pglite:\@electric-sql\/pglite:0.6.1:*:*:*:*:*:*:*` |
| Database | PostgreSQL | 16.16 | Syft: `cpe:2.3:a:postgresql-16:postgresql-16:16.16-1.pgdg12\+1:*:*:*:*:*:*:*` · NVD: `cpe:2.3:a:postgresql:postgresql:16.16:*:*:*:*:*:*:*` |
| Alta affidabilità | Patroni | 4.1.5 | `cpe:2.3:a:alexander_kukushkin\,_polina_bungina_project:python-patroni:4.1.5:*:*:*:*:*:*:*` |
| Driver Python | psycopg2-binary | 2.9.13 | `cpe:2.3:a:federico_di_gregorio_project:python-psycopg2-binary:2.9.13:*:*:*:*:*:*:*` |
| Coordinamento | etcd | 3.6.16 | `cpe:2.3:a:etcd:server\/v3:v3.6.16:*:*:*:*:*:*:*` |
| Identità (OIDC) | Keycloak | 26.8.2 | `cpe:2.3:a:redhat:keycloak:26.8.2:*:*:*:*:*:*:*` (aggiunto il 07/12/2026: vulnerabilità dalla pipeline Security, matrice `keycloak`) |
| Bilanciatore DB | HAProxy | 3.2.27 | `cpe:2.3:a:haproxy:haproxy:3.2.27:*:*:*:*:*:*:*` |
| Bilanciatore app | Caddy | 2.11.9 | `cpe:2.3:a:caddyserver:caddy\/v2:v2.11.9:*:*:*:*:*:*:*` |
| Sistema operativo | Debian (app, PostgreSQL) | 12 bookworm | pacchetti `deb` (89 nell'app, 174 in PostgreSQL) |
| Sistema operativo | Alpine (Caddy, HAProxy) | 3.x | pacchetti `apk` (32 e 24) |
| Toolchain Go | stdlib in Caddy / etcd / gosu | 1.27.3 / 1.26.10 / 1.24.6 | `cpe:2.3:a:golang:go:<versione>:-:*:*:*:*:*:*` |

L'elenco completo (ogni pacchetto npm, Debian, Alpine, Python e Go) è nelle SBOM in `.data/security/*.cdx.json`.

## Risultati

### Codice del progetto (npm)

| Fonte | Esito |
|---|---|
| Grype sulle dipendenze | 0 vulnerabilità |
| `npm audit` (283 dipendenze) | 1 vulnerabilità media, segnalata 4 volte lungo la catena |

**GHSA-67mh-4wv8-2f99** (esbuild ≤ 0.24.2: un sito web può interrogare il *server di sviluppo* di esbuild) in
`esbuild 0.18.20`, portato da `drizzle-kit → @esbuild-kit/esm-loader`. **Non sfruttabile qui**: drizzle-kit usa
esbuild solo per leggere la configurazione e non avvia il server di sviluppo; è una dipendenza di sviluppo e non entra
nell'immagine Docker. La correzione proposta da npm è un downgrade a drizzle-kit 0.18.1: **rischio accettato**, da
rivalutare a ogni nuova versione di drizzle-kit.

### Immagini Docker

| Immagine | Totale | Critical | High | Medium | Low/trascurabili | Con correzione |
|---|---|---|---|---|---|---|
| app (node:26 bookworm) | 250 | 2 | 54 | 102 | 92 | 13 |
| PostgreSQL + Patroni (postgres:16 bookworm) | 745 | 9 | 165 | 299 | 272 | 84 |
| Caddy 2.11.9 (alpine) | 40 | 1 | 21 | 17 | 1 | 20 |
| HAProxy 3.2.27 (alpine) | 28 | 0 | 18 | 10 | 0 | 11 |
| etcd 3.6.16 | 17 | 0 | 4 | 11 | 2 | 17 |

I numeri alti vengono quasi tutti dai **pacchetti del sistema operativo** delle immagini base, molti senza correzione
(`wont-fix`, `not-fixed`) o in componenti che l'app non usa. **I componenti principali non hanno vulnerabilità note**:
Node.js 26.14.0, PostgreSQL 16.16, Patroni 4.1.5, etcd 3.6.16 e Caddy 2.11.9. Fa eccezione HAProxy 3.2.27, con una
Medium da verificare (sotto).

### Critical e High con correzione disponibile

| Immagine | Componente | Versione | Corretta in | Vulnerabilità |
|---|---|---|---|---|
| PostgreSQL | Go stdlib in **gosu** | 1.24.6 | 1.24.13+ | **Critical** e High (35 avvisi Go). gosu serve solo all'entrypoint originale dell'immagine, che noi non usiamo |
| PostgreSQL | setuptools (venv Patroni) | 66.1.1 | 78.1.1 | High: GHSA-5rjg-fvgr-3xxf, GHSA-cx63-2mw6-8hw5 |
| app, PostgreSQL | libpam (4 pacchetti) | 1.5.2-6+deb12u2 | +deb12u3 | High: CVE-2025-6020 |
| app, PostgreSQL | zlib1g | 1:1.2.13.dfsg-1 | +deb12u1 | High: CVE-2026-85091 |
| Caddy | zlib (Alpine) | 1.3.2-r1 | 1.4-r0 | **Critical**: CVE-2026-4738 |
| Caddy, HAProxy | libssl3 / libcrypto3 (OpenSSL) | 3.5.9-r0 | 3.5.9-r1 | High: 4 CVE |
| Caddy, etcd | golang.org/x/net | 0.60.0 / 0.61.0 | 0.62.0 | High: GO-2026-6860 |
| Caddy, etcd | github.com/klauspost/compress | 1.20.1 / 1.18.7 | 1.20.2 | High: GO-2026-6865 (alias GHSA-fpmh-frq8-7rj8) |

### Critical senza correzione

| Immagine | Componente | Vulnerabilità | Stato |
|---|---|---|---|
| app, PostgreSQL | glibc (libc6, libc-bin, locales) 2.36 | CVE-2026-5450 | `wont-fix` in Debian 12: si risolve passando a **Debian 13 (trixie)** |
| PostgreSQL | libxml2 2.9.14 | CVE-2026-6653 | `wont-fix` in Debian 12 |
| PostgreSQL | libsqlite3 3.40.1 | CVE-2025-7458 | `wont-fix` in Debian 12 |

### Da verificare

- **HAProxy 3.2.27 · CVE-2026-33555 (Medium):** Grype indica come correzione la 3.3.6, cioè un altro ramo. Va
  controllato se è corretta nel ramo LTS 3.2, per esempio nella 3.2.28 appena uscita.

## Piano di aggiornamento

| # | Azione | Risolve |
|---|---|---|
| 1 | Immagine app su `node:26.14.0-trixie-slim` (Debian 13) e `apt-get upgrade` nella build | glibc Critical, libpam, zlib |
| 2 | Togliere **npm** dall'immagine finale: l'app non lo usa a runtime (144 dei 263 pacchetti npm dell'immagine sono di npm stesso) | superficie d'attacco ridotta |
| 3 | Immagine PostgreSQL su `postgres:16.16-trixie`, `apt-get upgrade`, togliere `gosu` (non usato), aggiornare pip e setuptools nel venv di Patroni | Go stdlib Critical, setuptools, glibc, libxml2, sqlite, libpam, zlib |
| 4 | HAProxy `3.2.28-alpine` | OpenSSL, possibile CVE-2026-33555 |
| 5 | etcd `v3.6.17` | da verificare con una nuova scansione: x/net, compress |
| 6 | Caddy fissato a `2.11.9-alpine` (ultima ricostruzione) | zlib e OpenSSL di Alpine; x/net e compress dentro Caddy restano fino alla prossima versione |
| 7 | **Versioni fissate** per tutte le immagini (niente `caddy:2`, `node:26`): build ripetibili e aggiornamenti visibili | |
| 8 | **Dependabot** (npm, Docker, GitHub Actions) e **scansione Grype in CI**, che fallisce su Critical/High correggibili | prevenzione |

## Dopo gli aggiornamenti (stesso giorno)

Piano applicato tramite pull request e pipeline (vedi «Pipeline» sotto). Nuove immagini: app su
`node:26.14.0-trixie-slim` senza npm; PostgreSQL su `postgres:16.16-trixie` senza gosu, pip e setuptools aggiornati;
Caddy `2.11.9-alpine` + `apk upgrade`; HAProxy `3.2.28-alpine`; etcd `v3.6.17`.

| Immagine | Prima: totale (Critical/High) | Dopo: totale (Critical/High) | Bloccanti¹ prima → dopo |
|---|---|---|---|
| app | 250 (2 / 54) | 205 (0 / 74) | 5 → **0** |
| PostgreSQL + Patroni | 745 (9 / 165) | 519 (6 / 135) | 42 → **0** |
| Caddy | 40 (1 / 21) | 28 (0 / 13) | 11 → **0**² |
| HAProxy | 28 (0 / 18) | 18 (0 / 10) | 8 → **0** |
| etcd | 17 (0 / 4) | 4 (0 / 0) | 4 → **0** |

¹ Critical o High con una correzione disponibile: sono quelle che fanno fallire la pipeline.
² Due avvisi Go dentro il binario di Caddy (GO-2026-6860, GO-2026-6865) sono **rischi accettati** in `.grype.yaml`:
si correggono solo con una nuova versione di Caddy, che Dependabot proporrà.

Le High in più dell'app vengono da Debian 13, che elenca vulnerabilità ancora senza correzione; le 6 Critical rimaste
in PostgreSQL sono tutte senza correzione disponibile. Restano visibili nella scheda Security del repository.

**Collazione:** passando da glibc 2.36 a 2.41 PostgreSQL segnala che l'ordinamento del testo può essere cambiato. Dopo
l'aggiornamento: `REINDEX DATABASE` e `ALTER DATABASE … REFRESH COLLATION VERSION` su `voli`, `postgres` e
`template1` (eseguiti sul primario, arrivano alla replica).

**Verifiche dopo l'aggiornamento:** aggiornamento a rotazione dello stack (171 controlli dell'app durante
l'aggiornamento: 165 OK, 3×503 durante lo switchover del database, 3 senza risposta durante la sostituzione di Caddy,
che è singolo); accesso e dati corretti; prova di failover sulla nuova immagine con 97/97 scritture confermate presenti.

## Pipeline

Gli aggiornamenti non si fanno a mano:

| Pipeline | Quando | Cosa fa |
|---|---|---|
| Dependabot (`.github/dependabot.yml`) | ogni lunedì | PR di aggiornamento per npm, Dockerfile, `docker-compose.yml`, GitHub Actions |
| CI (`ci.yml`) | push e PR | tipi, test, build, compose, build delle immagini |
| Security (`security.yml`) | push, PR, **ogni notte**, a mano | SBOM CycloneDX (artefatti), scansione Grype completa nella scheda Security, **blocco su Critical/High correggibili**, `npm audit` |
| Release (`release.yml`) | dopo una CI verde su master | nuova scansione e pubblicazione delle immagini su `ghcr.io` con SBOM e provenienza |

## SAST, DAST e VEX

| Pratica | Strumento | Dove |
|---|---|---|
| SCA + SBOM | Syft, Grype, `npm audit` | `security.yml` |
| SAST | CodeQL (`security-extended`) | `codeql.yml` |
| DAST | OWASP ZAP 2.17.0 (passiva su PR, attiva di notte) | `dast.yml`, `deploy/dast/` |
| VEX | OpenVEX v0.2.0, validato contro lo schema JSON ufficiale (check-jsonschema), firmato come attestazione delle immagini | `security/vex/`, `security.yml`, `release.yml` |

Dichiarazioni VEX attuali:

| Vulnerabilità | Componente | Stato | Motivo |
|---|---|---|---|
| GHSA-67mh-4wv8-2f99 | esbuild 0.18.20 (in drizzle-kit, sviluppo) | `not_affected` | `vulnerable_code_not_in_execute_path`: il server di sviluppo non viene avviato; non è nelle immagini |
| GO-2026-6860 | golang.org/x/net 0.60.0 in Caddy | `under_investigation` | correggibile solo con un nuovo Caddy; raggiungibilità non verificata; rischio accettato in `.grype.yaml` |
| GO-2026-6865 | klauspost/compress 1.20.1 in Caddy | `under_investigation` | come sopra |
| CVE-2026-33555 | HAProxy 3.2.28 | `under_investigation` | Medium; correzione indicata nel ramo 3.3, da verificare nel ramo 3.2 |

Una dichiarazione `not_affected` va scritta solo quando è dimostrata: per le librerie di Caddy non lo è ancora, quindi
restano `under_investigation`.

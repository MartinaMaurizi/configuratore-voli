# Configuratore voli

[![CI](https://github.com/MartinaMaurizi/configuratore-voli/actions/workflows/ci.yml/badge.svg)](https://github.com/MartinaMaurizi/configuratore-voli/actions/workflows/ci.yml)

Applicazione web per **cercare e confrontare voli**: backend TypeScript (Fastify), database PostgreSQL (Drizzle ORM),
frontend senza framework, accesso con **email e password** o **Microsoft Entra ID**. Progetto dimostrativo.

## Cosa fa

- **Ricerca**: solo andata o andata e ritorno, passeggeri, classe, numero massimo di scali; aeroporti con suggerimenti
  mentre si scrive, date da un calendario.
- **Risultati**: ordinati per migliore, prezzo, durata o orario; filtri per compagnia, bagaglio in stiva e
  rimborsabilità, che si spengono quando porterebbero a zero voli (solver SAT con DPLL, sotto); etichette
  *Migliore*, *Più economico*, *Più veloce*; dettaglio di voli e scali.
- **Confronto**: fino a 4 voli affiancati, con il valore migliore evidenziato riga per riga.
- **Storico**: ogni ricerca (anche fallita) è salvata con le sue offerte e si riapre con `/?s=<id>`; per una tratta,
  l'andamento del prezzo minimo.
- **Preferiti**: la ☆ su un risultato salva il volo nella pagina `/preferiti`, con il prezzo del momento della ricerca.
  Sono privati: ognuno vede e toglie solo i propri, anche *manager* e *admin*.
- **Accesso**: email e password (password salvate come hash scrypt), Keycloak e/o Microsoft Entra ID; un *user* vede le
  proprie ricerche, *manager* e *admin* quelle di tutti.

«Migliore» = indice 60% prezzo, 30% durata, 10% scali, normalizzati sulle offerte della stessa ricerca
(`src/flights/compare.ts`); si calcola sul server e si salva con la ricerca.

### Da dove arrivano i voli

Google Flights non ha un'API pubblica (QPX Express è chiusa dal 2018) e leggerne le pagine in automatico ne viola i
termini d'uso; anche Amadeus Self-Service ha chiuso nel 2026. L'app quindi parla con un **fornitore** attraverso
l'interfaccia `FlightProvider` (`src/flights/types.ts`):

- `mock` (predefinito): dati di prova deterministici, con compagnie inventate e la scritta «Dati di prova» in pagina;
- `serpapi`: **voli e prezzi reali di Google Flights** tramite [SerpApi](https://serpapi.com/google-flights-api)
  (`src/flights/providers/serpapi.ts`). Solo andata = 1 ricerca SerpApi; andata e ritorno = 1 + `SERPAPI_RETURN_OPTIONS`
  (default 3), perché Google Flights dà i ritorni di un'andata solo con una seconda chiamata: si completano le andate
  migliori e si compongono offerte andata + ritorno col prezzo totale. Bagaglio e rimborsabilità non sono disponibili
  (Google li dà solo come testo): i due filtri si disattivano con «non disponibile» e spariscono dal confronto. SerpApi legge le pagine di Google Flights: i termini d'uso di Google restano una zona
  grigia, quindi va bene per una demo, non per un uso commerciale;
- `duffel`: adattatore per l'API Duffel v2 (`src/flights/providers/duffel.ts`), scritto sulla documentazione e
  provato con una risposta d'esempio; va verificato con un token vero.

Un fornitore nuovo è un adattatore in più: servizio, database e pagine non cambiano.

**Voli reali con SerpApi:** account gratuito su <https://serpapi.com>, poi la chiave da
<https://serpapi.com/manage-api-key> nel `.env` (`FLIGHT_PROVIDER=serpapi` e `SERPAPI_KEY=…`) e riavvio del server.
I suggerimenti degli aeroporti coprono un elenco breve; un codice IATA di 3 lettere scritto a mano vale comunque.

## Avvio

Serve Node.js ≥ 22.

```bash
npm install
cp .env.example .env          # poi in .env: APP_SECRET=<openssl rand -base64 48>
npm run user:add -- --email admin@example.com --name "Admin" --role admin   # chiede la password (non si vede)
npm run dev                   # http://localhost:8090 → pagina di accesso
npm test                      # 74 test
```

`npm run dev` e `npm run user:add` leggono da soli il file `.env`. Con `LOCAL_SIGNUP=1` ci si può anche registrare
dalla pagina di accesso («Creane uno»). Per provare senza login: `DEV_AUTH_BYPASS=1 npm run dev` (togliendo
`LOCAL_AUTH` dal `.env`), con `DEV_USER_ROLE=manager` per vedere le ricerche di tutti.

Senza `DATABASE_URL` l'app usa **PGlite** (PostgreSQL compilato in WebAssembly) nella cartella `./.data`: stesso SQL e
stesse migrazioni di PostgreSQL, senza Docker. I test usano PGlite in memoria.

Con Docker: 2 copie dell'app, PostgreSQL 16 con failover automatico e bilanciatori (vedi «Alta affidabilità»):

```bash
cp .env.example .env          # APP_SECRET e LOCAL_AUTH=1 (o Entra)
docker compose up -d --build  # https://voli.localhost:8443 (http://localhost:8090 ci rimanda)
bash deploy/caddy/fidati.sh   # una volta: il Mac si fida della CA di Caddy (vedi «HTTPS»)
DATABASE_URL=postgresql://voli:voli@localhost:55433/voli npm run user:add -- --email admin@example.com --name Admin --role admin
```

## Alta affidabilità: più copie dell'app e failover del database

`docker compose up -d --build` avvia 10 container:

```
                 ┌─ app (copia 1) ─┐
browser → Caddy ─┤                 ├─ HAProxy ─┬─ pg1 (PostgreSQL + Patroni) ─┐
 :8443 (HTTPS)   └─ app (copia 2) ─┘   :55433  └─ pg2 (PostgreSQL + Patroni) ─┴─ etcd1 · etcd2 · etcd3
```

| Livello | Cosa succede se un pezzo si ferma |
|---|---|
| **App** (2 copie, `APP_REPLICAS`) | Caddy manda le richieste all'altra copia; quella ferma torna in giro entro ~30 s da quando riparte. |
| **Database** (Patroni) | La replica viene promossa primario; HAProxy sposta le connessioni; il vecchio primario, quando torna, si riallinea con `pg_rewind` e diventa replica. |
| **etcd** (3 nodi) | Decidono a maggioranza: uno può cadere senza conseguenze. |
| **Caddy, HAProxy** | Restano singoli (in produzione: bilanciatori gestiti o ridondati). |

**Replica sincrona** (`synchronous_mode`): con entrambi i nodi accesi un commit è confermato solo quando è anche sulla
replica, quindi un failover non perde transazioni confermate; se la replica è giù il primario continua da solo
(`synchronous_mode_strict: false`).

**Provato** con `bash deploy/failover-demo.sh` (spegne di colpo il primario mentre scrive una riga ogni 0,2 s e
interroga l'app), due volte: nuovo primario promosso da solo, **tutte le scritture confermate presenti (89/89, 88/88)**,
scritture ferme ~15 s, `/api/health` in 503 per ~22 s, nessuna copia dell'app riavviata; il vecchio primario riacceso
torna replica sincrona. I ~20 s vengono da `ttl: 20` in `deploy/patroni/patroni.yml` (Patroni aspetta che scada il
lock del primario sparito); si possono ridurre, con più rischio di failover inutili su una macchina lenta.

Perché le copie dell'app funzionino insieme, nessuna tiene in memoria qualcosa che conti:

| Cosa | Dove sta | Perché |
|---|---|---|
| Sessione | cookie cifrato con `APP_SECRET` (uguale per tutte) | qualunque copia riconosce l'utente |
| Limite ai tentativi | tabella `login_failures` | i 5 tentativi valgono in totale, non 5 per copia |
| Ricerche, utenti, audit | PostgreSQL | dati condivisi |
| Migrazioni | servizio `migrate` (una volta, prima delle copie) + advisory lock | due copie non modificano le tabelle insieme |

L'app gestisce le connessioni chiuse da HAProxy durante un failover (`pool.on("error")` in `src/db/client.ts`): senza,
il processo Node si chiuderebbe. Le copie si fidano di `X-Forwarded-For` solo con `TRUST_PROXY=1` (impostato in
compose, dove sono raggiungibili solo da Caddy). Resta in memoria solo una cache dell'utente di un minuto.

```bash
for i in 1 2 3 4; do curl -s https://voli.localhost:8443/api/health; echo; done   # "instance" alterna fra le copie
docker stop configuratore-voli-app-1                                  # una copia giù: il sito resta su
open http://localhost:7000                                            # HAProxy: quale nodo è primario (verde)
docker compose exec pg1 /opt/patroni/bin/patronictl -c /etc/patroni/patroni.yml list   # stato del cluster
bash deploy/failover-demo.sh                                          # failover del database dal vivo
```

## HTTPS

Con docker compose l'unico ingresso è Caddy (servizio `lb`) su **https://voli.localhost:8443**; chi apre
`http://localhost:8090` viene rimandato lì (301). Il certificato lo firma la **CA privata di Caddy** (`tls internal`):

- Caddy crea la CA al primo avvio e la conserva nel volume `caddy_data`; il certificato del sito (ECDSA P-256, SAN
  `voli.localhost`) dura 12 ore e si rinnova da solo;
- il browser si fida dopo `bash deploy/caddy/fidati.sh`, che copia il certificato radice (pubblico) nel portachiavi
  del tuo utente (login), solo per l'uso SSL, senza sudo: la password la chiede macOS in una finestra;
  `bash deploy/caddy/fidati.sh togli` lo toglie;
- la chiave della CA resta nel volume: chi la ottiene può firmare certificati che il tuo utente accetta per qualunque sito.
  Il volume non si copia altrove; quando non serve più: `fidati.sh togli` e `docker compose down -v`.

Insieme a HTTPS: `Strict-Transport-Security` (un anno, solo questo nome), cookie di sessione `Secure` (l'app riceve
`PUBLIC_URL` in HTTPS e `X-Forwarded-Proto` da Caddy con `TRUST_PROXY=1`), redirect di Keycloak sull'indirizzo HTTPS.
`voli.localhost` tiene i cookie separati dagli altri servizi su `localhost`.

Per un certificato vero: `CADDY_TLS="/certs/fullchain.pem /certs/privkey.pem"` con i file montati in `/certs`, oppure
un dominio pubblico in `SITE_ADDRESS` con le porte 80/443, e Caddy lo chiede da solo a Let's Encrypt.

Resta in HTTP **Keycloak** (`start-dev` su `localhost:8180`, solo sulla macchina): per la produzione va in modalità
`start` con HTTPS e PostgreSQL. `npm run dev` resta su `http://localhost:8090`.

## Pipeline CI/CD e sicurezza

| Pipeline | Quando | Cosa fa |
|---|---|---|
| **Dependabot** | ogni lunedì | apre PR con gli aggiornamenti di librerie npm, immagini Docker e GitHub Actions |
| **CI** | push e pull request | tipi, test, build, `docker-compose.yml` valido, build delle immagini |
| **Security** (SCA + SBOM) | push, PR, ogni notte | SBOM (CycloneDX, con CPE) e scansione Grype di ogni immagine; risultati nella scheda Security; **fallisce se c'è una vulnerabilità Critical/High correggibile**; `npm audit`; validazione del documento OpenVEX contro lo schema ufficiale |
| **CodeQL** (SAST) | push, PR, ogni lunedì | analisi statica del codice TypeScript/JavaScript e dei workflow, regole `security-extended`; risultati in Security → Code scanning |
| **DAST** (OWASP ZAP) | push e PR: passiva · ogni notte: attiva | avvia l'app vera (`deploy/dast/`), registra un utente e la attacca dall'esterno anche da collegato; **fallisce sui problemi FAIL** di `deploy/dast/rules.tsv`; rapporto negli artefatti |
| **Release** | dopo una CI verde su `master` | ripete la scansione e pubblica le immagini su `ghcr.io` con SBOM, provenienza e **attestazione OpenVEX firmata** |

Un aggiornamento entra così: Dependabot apre la PR → CI, Security, CodeQL e DAST la verificano → si fa il merge
(`master` è protetto: senza controlli verdi non si entra) → Release pubblica le immagini.

**OpenVEX** (`security/vex/configuratore-voli.openvex.json`): per ogni vulnerabilità valutata dice se ci riguarda
(`not_affected` con giustificazione, `under_investigation`, `affected`, `fixed`). È lo standard leggibile dalle
macchine; `.grype.yaml` contiene i rischi accettati nel formato che Grype usa per il controllo bloccante. Chi scarica
un'immagine da ghcr.io può verificare la VEX firmata: `gh attestation verify oci://ghcr.io/<proprietario>/configuratore-voli-app:latest --owner <proprietario>`.

DAST in locale: `bash deploy/dast/run.sh` (passiva) o `bash deploy/dast/run.sh full` (attiva); rapporto in
`deploy/dast/report/zap.html`. Inventario CPE e analisi: `docs/sicurezza/inventario-cpe.md`.

Le immagini hanno versioni fissate (niente `latest`): una build è ripetibile e ogni cambio di versione è una PR
visibile. Le GitHub Actions sono fissate all'impronta del commit (SHA), non a un'etichetta che si può spostare;
Dependabot propone solo aggiornamenti dentro i rami scelti (PostgreSQL 16, HAProxy 3.2, etcd 3.7). Dopo un aggiornamento di PostgreSQL che cambia la versione di glibc vanno ricostruiti gli indici (vedi
l'inventario).

## Accesso con email e password

- Gli account stanno nella tabella `users` (subject `local:<email>`). La password non è mai salvata: si salva l'hash
  **scrypt** (`node:crypto`, N = 2^15, r = 8, p = 1, sale casuale di 16 byte) nel formato
  `scrypt$N$r$p$<sale>$<hash>`, e la verifica usa un confronto a tempo costante.
- Stesso messaggio per email inesistente e password sbagliata; anche senza account si calcola un hash, così il tempo
  di risposta non rivela quali email sono registrate.
- Dopo 5 tentativi falliti per la stessa email dallo stesso IP (o 30 dallo stesso IP) l'accesso si blocca per
  15 minuti (`429` con `Retry-After`). I tentativi stanno nel database, quindi valgono per tutte le copie dell'app.
- Le richieste di accesso e registrazione devono essere JSON e venire dalla stessa origine (niente form da altri siti).
- Chi si registra da solo è sempre **user**: l'email non è verificata, quindi `ADMIN_USERS` non vale per questi account.
  Manager e admin si creano con `npm run user:add -- --role manager|admin`, che con un'email esistente aggiorna nome,
  ruolo e password. Il ruolo di un account locale vale dal database: cambia al login successivo o entro un minuto.
- `npm run users:list` mostra gli account e come sono salvate le password (algoritmo, parametri, sale, hash).
- `npm run user:remove -- email1 [email2 …]` elimina account locali dopo una conferma: le loro ricerche restano nello
  storico senza autore (`--with-searches` le elimina), l'ultimo admin non si elimina (salvo `--force`), ogni
  eliminazione va nell'audit.
- Con PGlite il database regge un solo processo: questi comandi si rifiutano di partire se il server è acceso.
- Accessi riusciti, falliti e registrazioni finiscono in `audit_events`.

## Filtri come configuratore: SAT con DPLL

Dopo ogni scelta nei filtri (compagnie, bagaglio in stiva, rimborsabile) la pagina chiede a
`POST /api/searches/:id/filters` quali opzioni degli altri filtri portano ancora ad almeno un volo; le altre si
spengono con il motivo («nessun volo con gli altri filtri», o «non disponibile» se il fornitore non dà il dato).

Il server traduce i voli della ricerca in una formula logica in forma normale congiuntiva (`src/flights/filters.ts`)
e la risolve con DPLL (`src/flights/sat/dpll.ts`, senza librerie): propagazione unitaria, letterali puri, scelta e
ritorno indietro.

- variabili: `volo:i` (il volo scelto), `bagaglio`, `rimborsabile`, `compagnia:<nome>`;
- clausole: almeno un volo (`volo:1 ∨ … ∨ volo:n`) e, per ogni volo, le sue caratteristiche
  (`volo:i → bagaglio` oppure `volo:i → ¬bagaglio`, `volo:i → compagnia:<sua>`, `volo:i → ¬compagnia:<altre>`);
- un'opzione *x* è disponibile se `F ∧ filtri degli altri gruppi ∧ x` è soddisfacibile; la soluzione indica anche
  un volo che rispetta i filtri.

Con poche decine di voli basterebbe guardarli uno per uno: i test (`test/dpll.test.ts`) confrontano il solver con
la ricerca esaustiva su 500 formule 3-SAT casuali e con il controllo diretto su 300 ricerche casuali. Il modello regge
anche vincoli che legano più scelte (andata e ritorno con la stessa compagnia, scali minimi…), dove l'elenco dei casi
esplode. Passando il mouse sul numero dei voli si vedono variabili, clausole, scelte e ritorni indietro del solver.

## Accesso con Keycloak

Keycloak 26 gira in docker compose (`keycloak`, http://localhost:8180) col realm **voli** importato a ogni avvio da
`deploy/keycloak/realm-voli.json`: client confidenziale `configuratore-voli` (solo *authorization code* con PKCE S256,
redirect URI e indirizzo di ritorno dopo l'uscita esatti), ruoli `manager` e `admin`, protezione dai tentativi a
forza bruta, password di almeno 12 caratteri, registrazione chiusa. Segreto del client, password della console e
degli utenti di prova stanno solo in `.env` (segnaposto `${…}` nel realm; senza, Keycloak non parte).

| Utente di prova | Ruolo nel realm | Profilo nell'app |
|---|---|---|
| giulia@example.com | — | user |
| paolo@example.com | `manager` | manager |
| sara@example.com | `admin` | admin |

- L'app scarica la configurazione dall'indirizzo interno (`KEYCLOAK_INTERNAL_URL=http://keycloak:8080/realms/voli`)
  e accetta solo token con l'issuer che vede il browser (`KEYCLOAK_ISSUER=http://localhost:8180/realms/voli`).
- Il ruolo viene dai ruoli del realm (claim `roles` dell'id_token, mapper nel realm); `ADMIN_USERS` vale anche qui.
  Serve un'email verificata. Account separati da quelli con password e da Entra (`subject` = `keycloak:<sub>`).
- **Uscita**: `/auth/logout` chiude la sessione dell'app e quella di Keycloak (*RP-initiated logout* con
  `id_token_hint`), poi torna su «Sei uscito»: il prossimo «Accedi con Keycloak» chiede di nuovo la password.
- HTTP senza TLS solo con Keycloak su `localhost` (l'app non parte altrimenti); `start-dev` con database interno:
  per la produzione servono `start`, HTTPS e PostgreSQL.

Console di amministrazione: http://localhost:8180/admin (utente `admin`, password `KEYCLOAK_ADMIN_PASSWORD`).

## Accesso con Entra ID

Flusso *authorization code* con PKCE (`openid-client`); la sessione è un cookie cifrato e firmato
(`@fastify/secure-session`, chiave derivata da `APP_SECRET`; `HttpOnly`, `Secure`, `SameSite=Lax`, 14 giorni).
Senza sessione le pagine portano al login e le API rispondono 401 (tranne `/api/health`).

| Profilo | Da dove | Vede |
|---|---|---|
| user | chiunque possa entrare | le proprie ricerche |
| manager | App Role `Manager` o gruppo `ENTRA_MANAGER_GROUP` | le ricerche di tutti, con chi le ha fatte |
| admin | App Role `Admin`, gruppo `ENTRA_ADMIN_GROUP` o email in `ADMIN_USERS` | come manager |

Gli ospiti del tenant e chi è fuori da `ENTRA_REQUIRED_GROUP` ricevono 403. Login e accessi negati sono registrati in
`audit_events`. L'andamento dei prezzi usa le ricerche di tutti: sono prezzi, senza chi ha cercato.

**Registrare l'app** (portale Azure → Microsoft Entra ID → App registrations → New registration):

1. Account solo di questo tenant; redirect URI di tipo **Web**: `PUBLIC_URL/auth/callback`
   (in locale `http://localhost:8090/auth/callback` con `npm run dev`, `https://voli.localhost:8443/auth/callback` con docker compose).
2. Certificates & secrets → nuovo client secret → `ENTRA_CLIENT_SECRET`.
3. Token configuration → claim `groups` e, se serve, `acct` (riconosce gli ospiti); oppure App roles con Value
   `Manager` / `Admin`, che hanno la precedenza sui gruppi.
4. `ENTRA_TENANT_ID` = Directory (tenant) ID, `ENTRA_CLIENT_ID` = Application (client) ID.

`DEV_AUTH_BYPASS=1` (utente fittizio) vale solo in locale: l'app non parte se è attivo insieme a Entra, in produzione o
con un `PUBLIC_URL` pubblico.

## Struttura

```
src/
  server.ts, app.ts, config.ts    avvio, rotte delle pagine e delle API, variabili d'ambiente
  auth/                           session.ts (cookie e rotte), password.ts (hash), attempts.ts (tentativi), users.ts,
                                  oidc.ts (OIDC: Entra e Keycloak), profile.ts (profilo dai claim)
scripts/user-add.ts               crea o aggiorna un account con email e password
  db/                             schema.ts (users, audit_events, searches, offers), client.ts (PostgreSQL o PGlite)
  flights/                        types.ts, providers/ (mock, serpapi, duffel), compare.ts, service.ts, airports.ts,
                                  filters.ts (filtri come SAT), sat/dpll.ts (solver DPLL)
public/
  index.html, storico.html        pagine
  accedi.html, accedi.js          pagina di accesso e registrazione
  search.js, storico.js           logica delle pagine
  fields.js                       calendario, campo aeroporto, contatori
  ui/ui.js, ui/app.css            kit dell'interfaccia: finestre, menu a tendina, suggerimenti; tema chiaro e scuro
drizzle/                          migrazioni SQL (npm run db:generate dopo aver cambiato lo schema; npm run db:migrate)
deploy/                           caddy/ (immagine e Caddyfile del bilanciatore), haproxy.cfg (connessioni al primario),
                                  keycloak/ (realm voli e avvio),
                                  patroni/ (immagine PostgreSQL + Patroni), failover-demo.sh
.github/                          workflows ci, security, release; dependabot.yml
docs/sicurezza/                   inventario CPE, vulnerabilità e piano
test/                             vitest
```

L'interfaccia non usa controlli nativi del browser (`alert`, `<select>`, `type=date`…): sono componenti accessibili da
tastiera. La Content Security Policy ammette solo script e stili dai file dell'app.

## API

| Metodo | Percorso | |
|---|---|---|
| GET | `/auth/login`, `/auth/logout` | pagina di accesso, uscita |
| POST | `/auth/password/login`, `/auth/password/register` | email e password |
| GET | `/auth/entra`, `/auth/callback` | accesso con Microsoft |
| GET | `/auth/keycloak`, `/auth/keycloak/callback` | accesso con Keycloak |
| GET | `/api/me` | utente collegato |
| GET | `/api/provider` | fornitore attivo |
| GET | `/api/airports?q=roma` | suggerimenti aeroporti |
| POST | `/api/searches` | esegue e salva una ricerca |
| GET | `/api/searches?origin=&destination=&limit=&mine=1` | storico |
| GET | `/api/searches/:id` | una ricerca con le sue offerte |
| POST | `/api/searches/:id/filters` | `{ carriers, bag, refund }` → opzioni dei filtri ancora possibili (DPLL) |
| GET | `/api/history?origin=&destination=&cabin=` | prezzo minimo per data di partenza e giorno di ricerca |
| GET | `/api/favorites?searchId=` | i propri preferiti (di una ricerca, con `searchId`) |
| POST | `/api/favorites` | `{ searchId, offerId }` salva un volo visibile all'utente (201 nuovo, 200 già salvato) |
| DELETE | `/api/favorites/:id` | toglie un proprio preferito (404 se non c'è o è di altri) |

## Possibili sviluppi

- HTTPS davanti all'app (per esempio Caddy) per l'uso fuori da `localhost`.
- Limite di ricerche per utente con un fornitore a pagamento.
- Più aeroporti, dall'API dei luoghi del fornitore.

# Configuratore voli

Applicazione web per **cercare e confrontare voli**: backend TypeScript (Fastify), database PostgreSQL (Drizzle ORM),
frontend senza framework, accesso con **email e password** o **Microsoft Entra ID**. Progetto dimostrativo.

## Cosa fa

- **Ricerca**: solo andata o andata e ritorno, passeggeri, classe, numero massimo di scali; aeroporti con suggerimenti
  mentre si scrive, date da un calendario.
- **Risultati**: ordinati per migliore, prezzo, durata o orario; filtri per compagnia, bagaglio in stiva e
  rimborsabilità; etichette *Migliore*, *Più economico*, *Più veloce*; dettaglio di voli e scali.
- **Confronto**: fino a 4 voli affiancati, con il valore migliore evidenziato riga per riga.
- **Storico**: ogni ricerca (anche fallita) è salvata con le sue offerte e si riapre con `/?s=<id>`; per una tratta,
  l'andamento del prezzo minimo.
- **Accesso**: email e password (password salvate come hash scrypt) e/o Microsoft Entra ID; un *user* vede le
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
  (Google li dà solo come testo). SerpApi legge le pagine di Google Flights: i termini d'uso di Google restano una zona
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

Con Docker: PostgreSQL 16, **2 copie dell'app** e un bilanciatore (vedi «Più copie dell'app»):

```bash
cp .env.example .env          # APP_SECRET e LOCAL_AUTH=1 (o Entra)
docker compose up -d --build  # http://localhost:8090
DATABASE_URL=postgresql://voli:voli@localhost:55433/voli npm run user:add -- --email admin@example.com --name Admin --role admin
```

## Più copie dell'app (alta affidabilità)

`docker compose` avvia **2 copie** dell'app (`APP_REPLICAS` per cambiarle) dietro **Caddy**, che distribuisce le
richieste a turno, riprova su un'altra copia se una non risponde e la esclude per 30 secondi. Se una copia si
ferma, il sito resta in piedi; quando riparte, torna in giro entro circa 30 secondi.

Provato con Docker: spegnendo una copia sotto richieste continue, nessuna risposta d'errore; una sessione aperta su una
copia vale sull'altra; 5 password sbagliate distribuite sulle due copie bloccano l'account; due migrazioni lanciate
insieme su un database vuoto finiscono entrambe senza errori, con le migrazioni registrate una volta sola.

Perché funzioni con più copie, nessuna tiene in memoria qualcosa che conti:

| Cosa | Dove sta | Perché |
|---|---|---|
| Sessione | cookie cifrato con `APP_SECRET` (uguale per tutte) | qualunque copia riconosce l'utente: niente sessioni "appiccicose" |
| Limite ai tentativi | tabella `login_failures` | i 5 tentativi valgono in totale, non 5 per copia |
| Ricerche, utenti, audit | PostgreSQL | dati condivisi |
| Migrazioni | servizio `migrate` (una volta, prima delle copie) + advisory lock | due copie non modificano le tabelle insieme |

Le copie si fidano di `X-Forwarded-For` (l'IP vero del client, che serve al limite ai tentativi) solo con
`TRUST_PROXY=1`, impostato in docker compose: lì sono raggiungibili solo da Caddy, che sostituisce l'intestazione
mandata dal client. Senza un proxy davanti va lasciato spento, altrimenti un client potrebbe inventarsi un IP nuovo a
ogni tentativo.

Resta in memoria solo una cache dell'utente di un minuto (un cambio di ruolo arriva a tutte le copie entro un minuto).
`GET /api/health` controlla anche il database e dice quale copia ha risposto (`instance`, anche nell'intestazione
`X-Instance`): chiamandolo più volte si vede il bilanciamento.

```bash
for i in 1 2 3 4; do curl -s localhost:8090/api/health; echo; done   # instance alterna fra le copie
docker stop configuratore-voli-app-1      # spegne una copia: il sito resta su, risponde solo l'altra
docker start configuratore-voli-app-1     # la riaccende: Caddy la rimette in giro
APP_REPLICAS=3 docker compose up -d       # tre copie
```

Non coperto qui: PostgreSQL resta un'istanza sola (in produzione: un servizio gestito con failover, es. Azure
Database for PostgreSQL o AWS RDS Multi-AZ) e il bilanciatore è uno solo.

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
   (in locale `http://localhost:8090/auth/callback`).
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
                                  entra.ts (OIDC), profile.ts (profilo dai claim Entra)
scripts/user-add.ts               crea o aggiorna un account con email e password
  db/                             schema.ts (users, audit_events, searches, offers), client.ts (PostgreSQL o PGlite)
  flights/                        types.ts, providers/ (mock, serpapi, duffel), compare.ts, service.ts, airports.ts
public/
  index.html, storico.html        pagine
  accedi.html, accedi.js          pagina di accesso e registrazione
  search.js, storico.js           logica delle pagine
  fields.js                       calendario, campo aeroporto, contatori
  ui/ui.js, ui/app.css            kit dell'interfaccia: finestre, menu a tendina, suggerimenti; tema chiaro e scuro
drizzle/                          migrazioni SQL (npm run db:generate dopo aver cambiato lo schema; npm run db:migrate)
deploy/Caddyfile                  bilanciatore davanti alle copie dell'app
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
| GET | `/api/me` | utente collegato |
| GET | `/api/provider` | fornitore attivo |
| GET | `/api/airports?q=roma` | suggerimenti aeroporti |
| POST | `/api/searches` | esegue e salva una ricerca |
| GET | `/api/searches?origin=&destination=&limit=&mine=1` | storico |
| GET | `/api/searches/:id` | una ricerca con le sue offerte |
| GET | `/api/history?origin=&destination=&cabin=` | prezzo minimo per data di partenza e giorno di ricerca |

## Possibili sviluppi

- HTTPS davanti all'app (per esempio Caddy) per l'uso fuori da `localhost`.
- Limite di ricerche per utente con un fornitore a pagamento.
- Più aeroporti, dall'API dei luoghi del fornitore.

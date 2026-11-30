# Configuratore voli

Applicazione web per **cercare e confrontare voli**: backend TypeScript (Fastify), database PostgreSQL (Drizzle ORM),
frontend senza framework, accesso con **Microsoft Entra ID**. Progetto dimostrativo.

## Cosa fa

- **Ricerca**: solo andata o andata e ritorno, passeggeri, classe, numero massimo di scali; aeroporti con suggerimenti
  mentre si scrive, date da un calendario.
- **Risultati**: ordinati per migliore, prezzo, durata o orario; filtri per compagnia, bagaglio in stiva e
  rimborsabilità; etichette *Migliore*, *Più economico*, *Più veloce*; dettaglio di voli e scali.
- **Confronto**: fino a 4 voli affiancati, con il valore migliore evidenziato riga per riga.
- **Storico**: ogni ricerca (anche fallita) è salvata con le sue offerte e si riapre con `/?s=<id>`; per una tratta,
  l'andamento del prezzo minimo.
- **Accesso**: login Entra ID; un *user* vede le proprie ricerche, *manager* e *admin* quelle di tutti.

«Migliore» = indice 60% prezzo, 30% durata, 10% scali, normalizzati sulle offerte della stessa ricerca
(`src/flights/compare.ts`); si calcola sul server e si salva con la ricerca.

### Da dove arrivano i voli

Google Flights non ha un'API pubblica (QPX Express è chiusa dal 2018) e leggerne le pagine in automatico ne viola i
termini d'uso; anche Amadeus Self-Service ha chiuso nel 2026. L'app quindi parla con un **fornitore** attraverso
l'interfaccia `FlightProvider` (`src/flights/types.ts`):

- `mock` (predefinito): dati di prova deterministici, con compagnie inventate e la scritta «Dati di prova» in pagina;
- `duffel`: adattatore per l'API Duffel v2 (`src/flights/providers/duffel.ts`), scritto sulla documentazione e
  provato con una risposta d'esempio; va verificato con un token vero.

Un fornitore nuovo è un adattatore in più: servizio, database e pagine non cambiano.

## Avvio

Serve Node.js ≥ 22.

```bash
npm install
DEV_AUTH_BYPASS=1 npm run dev                         # http://localhost:8090 — utente di sviluppo, dati di prova
DEV_AUTH_BYPASS=1 DEV_USER_ROLE=manager npm run dev   # per vedere le ricerche di tutti
npm test                                              # 37 test
```

Senza `DATABASE_URL` l'app usa **PGlite** (PostgreSQL compilato in WebAssembly) nella cartella `./.data`: stesso SQL e
stesse migrazioni di PostgreSQL, senza Docker. I test usano PGlite in memoria.

Con Docker (PostgreSQL 16):

```bash
cp .env.example .env        # APP_SECRET ed ENTRA_* (in Docker l'app gira in modalità produzione: serve Entra)
docker compose up -d --build
```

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
  auth/                           entra.ts (OIDC), profile.ts (profilo dai claim), session.ts (cookie e rotte), users.ts
  db/                             schema.ts (users, audit_events, searches, offers), client.ts (PostgreSQL o PGlite)
  flights/                        types.ts, providers/ (mock, duffel), compare.ts, service.ts, airports.ts
public/
  index.html, storico.html        pagine
  search.js, storico.js           logica delle pagine
  fields.js                       calendario, campo aeroporto, contatori
  ui/ui.js, ui/app.css            kit dell'interfaccia: finestre, menu a tendina, suggerimenti; tema chiaro e scuro
drizzle/                          migrazioni SQL (npm run db:generate dopo aver cambiato lo schema)
test/                             vitest
```

L'interfaccia non usa controlli nativi del browser (`alert`, `<select>`, `type=date`…): sono componenti accessibili da
tastiera. La Content Security Policy ammette solo script e stili dai file dell'app.

## API

| Metodo | Percorso | |
|---|---|---|
| GET | `/auth/login`, `/auth/callback`, `/auth/logout` | accesso |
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

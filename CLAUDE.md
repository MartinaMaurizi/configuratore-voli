# Configuratore voli — guida agente

Ricerca e confronto voli; progetto dimostrativo personale. Dettagli in `README.md`.

## Regole

- Progetto personale e indipendente: niente nomi, loghi, testi o codice di aziende (email di esempio `@example.com`).
- I voli arrivano solo da un `FlightProvider` (`src/flights/types.ts`). Fornitore nuovo = adattatore in
  `src/flights/providers/` + una riga in `providers/index.ts`; servizio, DB e pagine non cambiano.
- Le offerte si salvano normalizzate e classificate (`offers.data`): lo storico non si ricalcola.
- Dati di prova: compagnie inventate e scritta «Dati di prova» visibile.
- Accesso (`src/auth/`): ogni API chiama `requireActor`, ogni pagina `pageActor`. User = proprie ricerche,
  manager/admin = tutte (`seesAll`); una ricerca altrui risponde 404. `DEV_AUTH_BYPASS` solo in locale.
- Segreti (token del fornitore, `APP_SECRET`, `ENTRA_CLIENT_SECRET`) solo in `.env`: mai in git, log o risposte.
- UI: niente controlli nativi (`alert`/`confirm`, `<select>` visibili, `<datalist>`, `type=date`): `UI.*`
  (`public/ui/ui.js`) e `VF.*` (`public/fields.js`). La CSP non ammette script o `style=""` nel markup.
- Schema cambiato → `npm run db:generate` e commit della migrazione.

## Comandi

```bash
DEV_AUTH_BYPASS=1 npm run dev
npm test
npm run typecheck
docker compose up -d --build
```

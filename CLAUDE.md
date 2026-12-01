# Configuratore voli — guida agente

Ricerca e confronto voli; progetto dimostrativo personale. Dettagli in `README.md`.

## Regole

- Progetto personale e indipendente: niente nomi, loghi, testi o codice di aziende (email di esempio `@example.com`).
- I voli arrivano solo da un `FlightProvider` (`src/flights/types.ts`). Fornitore nuovo = adattatore in
  `src/flights/providers/` + una riga in `providers/index.ts`; servizio, DB e pagine non cambiano.
- Le offerte si salvano normalizzate e classificate (`offers.data`): lo storico non si ricalcola.
- Dati di prova: compagnie inventate e scritta «Dati di prova» visibile. Voli reali: `serpapi` (Google Flights);
  ogni chiamata consuma il piano SerpApi, quindi niente chiamate in più del necessario.
- Password: solo hash scrypt (`src/auth/password.ts`), mai in chiaro né nei log; chi si registra da solo è sempre user.
- Accesso (`src/auth/`): ogni API chiama `requireActor`, ogni pagina `pageActor`. User = proprie ricerche,
  manager/admin = tutte (`seesAll`); una ricerca altrui risponde 404. `DEV_AUTH_BYPASS` solo in locale.
- Segreti (token del fornitore, `APP_SECRET`, `ENTRA_CLIENT_SECRET`) solo in `.env`: mai in git, log o risposte.
- UI: niente controlli nativi (`alert`/`confirm`, `<select>` visibili, `<datalist>`, `type=date`): `UI.*`
  (`public/ui/ui.js`) e `VF.*` (`public/fields.js`). La CSP non ammette script o `style=""` nel markup.
- Database HA in compose: Patroni (pg1, pg2) + etcd ×3 + HAProxy (sempre al primario). Il pool `pg` deve gestire
  `error` (connessioni chiuse al failover). Prova: `bash deploy/failover-demo.sh`.
- Più copie (docker compose: 2 repliche dietro Caddy): niente stato in memoria che conti. Sessione nel cookie,
  tentativi in `login_failures`, dati in PostgreSQL; migrazioni dal servizio `migrate` (advisory lock in `db/client.ts`).
  `TRUST_PROXY=1` solo dietro Caddy. Guardia: `test/attempts.test.ts` (due copie sullo stesso database).
- Aggiornamenti e sicurezza solo via pipeline: Dependabot → PR → CI + Security (Grype blocca Critical/High
  correggibili) → merge → Release (ghcr.io). Versioni delle immagini sempre fissate; rischi accettati in `.grype.yaml`
  col motivo, stato standard in OpenVEX (`security/vex/`, `not_affected` solo se dimostrato). Inventario:
  `docs/sicurezza/inventario-cpe.md`. SAST: CodeQL; DAST: `bash deploy/dast/run.sh` (ZAP, regole in rules.tsv).
- Schema cambiato → `npm run db:generate` e commit della migrazione.

## Comandi

```bash
npm run dev                  # legge .env (LOCAL_AUTH=1 per email e password)
npm run user:add -- --email a@example.com --name "A" --role admin
npm test
npm run typecheck
docker compose up -d --build
```

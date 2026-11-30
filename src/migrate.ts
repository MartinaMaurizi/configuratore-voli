/**
 * Applica le migrazioni ed esce. Con più copie dell'app è il passo di rilascio che va eseguito una volta sola, prima
 * di avviarle (in docker compose: il servizio `migrate`); le copie partono con MIGRATE_ON_START=0.
 *
 *   npm run db:migrate            (sviluppo, legge .env)
 *   node dist/migrate.js          (immagine Docker)
 */
import { openDb } from "./db/client.js";

const databaseUrl = process.env.DATABASE_URL?.trim() || undefined;
const handle = await openDb({ databaseUrl, pgliteDir: process.env.PGLITE_DIR ?? "./.data/pglite", migrate: true });
await handle.close();
console.log(`migrazioni applicate (${handle.kind})`);

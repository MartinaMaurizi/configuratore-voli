/**
 * Applica le migrazioni ed esce. Con più copie dell'app è il passo di rilascio che va eseguito una volta sola, prima
 * di avviarle (in docker compose: il servizio `migrate`); le copie partono con MIGRATE_ON_START=0.
 * Se il database non è ancora pronto (cluster che elegge il primario) riprova per un paio di minuti.
 *
 *   npm run db:migrate            (sviluppo, legge .env)
 *   node dist/migrate.js          (immagine Docker)
 */
import { openDb } from "./db/client.js";

const databaseUrl = process.env.DATABASE_URL?.trim() || undefined;
const attempts = 60;
for (let i = 1; ; i++) {
  try {
    const handle = await openDb({ databaseUrl, pgliteDir: process.env.PGLITE_DIR ?? "./.data/pglite", migrate: true });
    await handle.close();
    console.log(`migrazioni applicate (${handle.kind})`);
    break;
  } catch (err) {
    if (!databaseUrl || i === attempts) throw err;
    console.log(`database non ancora pronto (${(err as Error).message}): nuovo tentativo ${i + 1}/${attempts} tra 2 s`);
    await new Promise((ok) => setTimeout(ok, 2_000));
  }
}

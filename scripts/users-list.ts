/**
 * Mostra gli utenti e come sono salvate le password: mai in chiaro, solo l'hash scrypt diviso nelle sue parti.
 *
 *   npm run users:list            (hash accorciato)
 *   npm run users:list -- --full  (hash completo)
 *
 * Con PGlite (database in ./.data) il server va fermato prima: il database regge un solo processo alla volta.
 */
import { asc } from "drizzle-orm";
import { openDb } from "../src/db/client.js";
import { users } from "../src/db/schema.js";

const full = process.argv.includes("--full");
const cut = (s: string, n: number) => (full || s.length <= n ? s : `${s.slice(0, n)}…`);

const handle = await openDb({ databaseUrl: process.env.DATABASE_URL, pgliteDir: process.env.PGLITE_DIR ?? "./.data/pglite" }).catch((err: Error) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
});

try {
  const rows = await handle.db
    .select({ email: users.email, name: users.name, role: users.role, subject: users.subject, hash: users.passwordHash })
    .from(users)
    .orderBy(asc(users.id));

  const local = rows.filter((r) => r.hash);
  const others = rows.length - local.length;
  console.log(`\nUtenti con email e password: ${local.length}${others ? ` (più ${others} senza password: Entra ID, Keycloak o utente di sviluppo)` : ""}\n`);

  for (const u of local) {
    const [algo, n, r, p, salt, hash] = u.hash!.split("$");
    console.log(`${u.email}  ·  ${u.name}  ·  ${u.role}`);
    console.log(`  salvato nel database : ${cut(u.hash!, 60)}`);
    console.log(`  algoritmo            : ${algo}`);
    console.log(`  parametri            : N=${n}, r=${r}, p=${p}`);
    console.log(`  sale (casuale)       : ${salt}`);
    console.log(`  hash                 : ${cut(hash ?? "", 40)}`);
    console.log("");
  }
  console.log("La password non è salvata da nessuna parte: al login si ricalcola l'hash con lo stesso sale e si confrontano i risultati.\n");
} finally {
  await handle.close();
}

/**
 * Elimina uno o più account con email e password.
 *
 *   npm run user:remove -- x@example.com registrato@example.com
 *   npm run user:remove -- x@example.com --with-searches   (elimina anche le loro ricerche)
 *   npm run user:remove -- x@example.com --yes             (senza domanda di conferma)
 *
 * Senza --with-searches le ricerche restano nello storico senza autore. Non elimina l'ultimo admin (salvo --force).
 * Con PGlite (database in ./.data) il server va fermato prima.
 */
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { normalizeEmail, planRemoval, removeLocalAccounts } from "../src/auth/users.js";
import { openDb } from "../src/db/client.js";

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { "with-searches": { type: "boolean", default: false }, yes: { type: "boolean", default: false }, force: { type: "boolean", default: false } },
});
const emails = positionals.map(normalizeEmail).filter(Boolean);
if (!emails.length) fail("Uso: npm run user:remove -- email1@example.com [email2 …] [--with-searches] [--yes]");

const handle = await openDb({ databaseUrl: process.env.DATABASE_URL, pgliteDir: process.env.PGLITE_DIR ?? "./.data/pglite" }).catch((err: Error) =>
  fail(err.message),
);

try {
  const plan = await planRemoval(handle.db, emails);
  for (const m of plan.missing) console.log(`Nessun account con email e password per ${m}: ignorato.`);
  if (!plan.found.length) {
    console.log("Niente da eliminare.");
  } else {
    if (plan.removesLastAdmin && !values.force)
      fail("Così non resterebbe nessun amministratore con email e password: crea prima un altro admin con npm run user:add, oppure aggiungi --force.");

    const withSearches = values["with-searches"];
    console.log("\nVerranno eliminati:");
    for (const f of plan.found)
      console.log(`  ${f.email}  ·  ${f.name}  ·  ${f.role}  ·  ${f.searches} ricerche${f.searches ? (withSearches ? " (eliminate)" : " (restano senza autore)") : ""}`);
    console.log("L'operazione non si può annullare.\n");

    let ok = values.yes;
    if (!ok) {
      if (!process.stdin.isTTY) fail("Senza terminale interattivo serve --yes per confermare.");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      ok = /^s(i|ì)?$/i.test((await rl.question("Confermi? (s/N) ")).trim());
      rl.close();
    }
    if (!ok) {
      console.log("Annullato: nessun account eliminato.");
    } else {
      const n = await removeLocalAccounts(handle.db, plan.found.map((f) => f.id), { withSearches });
      console.log(`Eliminati ${n} account.`);
    }
  }
} finally {
  await handle.close();
}

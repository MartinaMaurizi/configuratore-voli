/**
 * Crea o aggiorna un account con email e password.
 *
 *   npm run user:add -- --email anna@example.com --name "Anna Rossi" [--role user|manager|admin]
 *
 * La password si digita senza eco (due volte); senza terminale interattivo si legge da USER_PASSWORD.
 * Se l'email esiste già, aggiorna nome, ruolo e password. Usa lo stesso database del server (DATABASE_URL, oppure
 * PGlite in PGLITE_DIR): con PGlite il server va fermato prima.
 */
import { parseArgs } from "node:util";
import { hashPassword, passwordProblem } from "../src/auth/password.js";
import { normalizeEmail, upsertLocalAccount } from "../src/auth/users.js";
import { ROLES, type Role } from "../src/config.js";
import { openDb } from "../src/db/client.js";

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

/** Legge una riga dal terminale senza mostrarla (raw mode); Ctrl+C annulla. */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(value);
        }
        if (ch === "\u0003") {
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else if (ch >= " ") value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

const { values } = parseArgs({
  options: { email: { type: "string" }, name: { type: "string" }, role: { type: "string", default: "user" } },
});
const email = normalizeEmail(values.email ?? "");
const name = (values.name ?? "").trim();
const role = values.role as Role;
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Uso: npm run user:add -- --email anna@example.com --name "Anna Rossi" [--role user|manager|admin]');
if (!name) fail("Manca --name");
if (!ROLES.includes(role)) fail(`--role deve essere ${ROLES.join(", ")}`);

let password: string;
if (process.stdin.isTTY) {
  password = await askHidden("Password: ");
  if ((await askHidden("Ripeti la password: ")) !== password) fail("Le due password non coincidono.");
} else {
  password = process.env.USER_PASSWORD ?? fail("Senza terminale interattivo la password va in USER_PASSWORD.");
}
const problem = passwordProblem(password, email);
if (problem) fail(problem);

const handle = await openDb({ databaseUrl: process.env.DATABASE_URL, pgliteDir: process.env.PGLITE_DIR ?? "./.data/pglite" }).catch((err: Error) =>
  fail(err.message),
);
try {
  const result = await upsertLocalAccount(handle.db, { email, name, role, passwordHash: await hashPassword(password) });
  process.stdout.write(`${result === "created" ? "Creato" : "Aggiornato"}: ${email} (${role})\n`);
} finally {
  await handle.close();
}

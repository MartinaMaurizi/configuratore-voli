import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema.js";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

/** Chiave dell'advisory lock delle migrazioni (un numero qualsiasi, uguale per tutte le copie). */
const MIGRATION_LOCK = 7_461_302_115;

/** Cartella `drizzle/` del pacchetto, sia da `src/` (tsx) sia da `dist/` (build). */
export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "drizzle");

export interface DbHandle {
  db: Db;
  kind: "postgres" | "pglite";
  close(): Promise<void>;
}

/**
 * PostgreSQL vero se c'è DATABASE_URL (docker compose, produzione); altrimenti PGlite, cioè PostgreSQL compilato in
 * WebAssembly dentro Node: stesso SQL e stesse migrazioni, per sviluppare e testare senza Docker.
 * `pgliteDir` = "memory://" per un database in memoria (test).
 *
 * Migrazioni: con `migrate` (default) si applicano all'apertura. Con più copie dell'app conviene `migrate: false` e un
 * passo separato (`npm run db:migrate`); in ogni caso su PostgreSQL un advisory lock fa sì che, se due copie partono
 * insieme, una sola applichi le migrazioni mentre l'altra aspetta e poi trova tutto già fatto.
 */
export async function openDb(opts: { databaseUrl?: string; pgliteDir?: string; migrate?: boolean }): Promise<DbHandle> {
  const runMigrations = opts.migrate ?? true;
  if (opts.databaseUrl) {
    const pg = (await import("pg")).default;
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const pool = new pg.Pool({ connectionString: opts.databaseUrl, max: 10, connectionTimeoutMillis: 5_000 });
    // Una connessione inattiva chiusa dal server (es. HAProxy dopo un failover del database) emette "error" sul pool:
    // senza questo gestore Node chiuderebbe il processo. Il pool la scarta e la prossima query ne apre una nuova,
    // verso il nuovo primario.
    pool.on("error", (err) => console.warn(`database: connessione persa (${err.message}); verrà riaperta`));
    if (runMigrations) {
      const conn = await pool.connect();
      try {
        // stessa connessione per lock, migrazioni e unlock: il lock di sessione vale solo su quella
        await conn.query("select pg_advisory_lock($1)", [MIGRATION_LOCK]);
        try {
          await migrate(drizzle(conn, { schema }), { migrationsFolder: MIGRATIONS_DIR });
        } finally {
          await conn.query("select pg_advisory_unlock($1)", [MIGRATION_LOCK]);
        }
      } finally {
        conn.release();
      }
    }
    const db = drizzle(pool, { schema });
    return { db: db as unknown as Db, kind: "postgres", close: () => pool.end() };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const dir = opts.pgliteDir ?? "memory://";
  let unlock = () => {};
  if (!dir.startsWith("memory://")) {
    mkdirSync(dir, { recursive: true });
    unlock = lockDir(dir);
  }
  const client = new PGlite(dir);
  const db = drizzle(client, { schema });
  if (runMigrations) await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  return {
    db: db as unknown as Db,
    kind: "pglite",
    close: async () => {
      await client.close();
      unlock();
    },
  };
}

/**
 * PGlite su disco regge un solo processo alla volta: due insieme (es. server e `npm run user:add`) possono rovinare i
 * dati. Un file di blocco col pid lo impedisce; un blocco lasciato da un processo terminato si riprende.
 */
function lockDir(dir: string): () => void {
  const file = `${path.resolve(dir)}.lock`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      const release = () => rmSync(file, { force: true });
      process.once("exit", release);
      return release;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const pid = Number(readFileSync(file, "utf8"));
      if (pid && pid !== process.pid && isAlive(pid))
        throw new Error(`Il database ${dir} è già aperto dal processo ${pid} (il server?): fermalo e riprova.`);
      rmSync(file, { force: true }); // blocco orfano
    }
  }
  throw new Error(`impossibile bloccare il database ${dir}`);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

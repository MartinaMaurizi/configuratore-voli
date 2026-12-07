/**
 * Utenti e registro degli eventi di accesso.
 *
 * Tre tipi di account nella stessa tabella, distinti dal `subject`:
 *  - Entra ID: subject = `oid` del tenant; nome, email e ruolo arrivano dal token e si aggiornano a ogni accesso;
 *  - Keycloak: subject = `keycloak:<sub>`; come Entra, il token è la fonte (ruoli del realm);
 *  - email e password: subject = `local:<email>`; il database è la fonte del ruolo (lo cambia `npm run user:add`).
 */
import { and, count, eq, inArray, like, notInArray } from "drizzle-orm";
import type { Role } from "../config.js";
import type { Db } from "../db/client.js";
import { auditEvents, searches, users } from "../db/schema.js";
import type { Profile } from "./profile.js";

/** L'utente che sta facendo la richiesta. */
export interface Actor {
  readonly id: number;
  readonly email: string;
  readonly name: string;
  readonly role: Role;
}

/** Manager e admin vedono le ricerche di tutti; un user solo le proprie. */
export const seesAll = (a: Actor): boolean => a.role === "manager" || a.role === "admin";

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export const localSubject = (email: string) => `local:${normalizeEmail(email)}`;
const isLocal = (subject: string) => subject.startsWith("local:");

async function saveExternalUser(db: Db, p: Profile): Promise<Actor> {
  const now = new Date();
  const [row] = await db
    .insert(users)
    .values({ subject: p.subject, email: p.email, name: p.name, role: p.role, lastSeenAt: now })
    .onConflictDoUpdate({ target: users.subject, set: { email: p.email, name: p.name, role: p.role, lastSeenAt: now } })
    .returning({ id: users.id });
  if (!row) throw new Error("salvataggio dell'utente non riuscito");
  return { id: row.id, email: p.email, name: p.name, role: p.role };
}

/** Account locale: legge ruolo e nome dal database; null se l'account non c'è più (la sessione non vale). */
async function touchLocalUser(db: Db, subject: string): Promise<Actor | null> {
  const [row] = await db
    .update(users)
    .set({ lastSeenAt: new Date() })
    .where(eq(users.subject, subject))
    .returning({ id: users.id, email: users.email, name: users.name, role: users.role });
  return row ? { ...row, role: row.role as Role } : null;
}

/**
 * Dal profilo in sessione all'utente del database. Tiene il risultato in memoria per un minuto (una pagina con dieci
 * chiamate non scrive dieci volte); se il profilo Entra o Keycloak cambia, salva subito. Con `fresh` (al login) rilegge sempre:
 * un cambio di ruolo di un account locale vale dal login successivo o, a sessione aperta, entro un minuto.
 */
export function actorLookup(db: Db, ttlMs = 60_000) {
  const recent = new Map<string, { actor: Actor; until: number }>();
  return async (p: Profile, opts: { fresh?: boolean } = {}): Promise<Actor | null> => {
    const hit = opts.fresh ? undefined : recent.get(p.subject);
    const same = hit && (isLocal(p.subject) || (hit.actor.email === p.email && hit.actor.name === p.name && hit.actor.role === p.role));
    if (hit && same && hit.until > Date.now()) return hit.actor;
    const actor = isLocal(p.subject) ? await touchLocalUser(db, p.subject) : await saveExternalUser(db, p);
    if (actor) recent.set(p.subject, { actor, until: Date.now() + ttlMs });
    else recent.delete(p.subject);
    return actor;
  };
}

export interface LocalAccount {
  id: number;
  subject: string;
  email: string;
  name: string;
  role: Role;
  passwordHash: string | null;
}

export async function findLocalAccount(db: Db, email: string): Promise<LocalAccount | null> {
  const [row] = await db
    .select({ id: users.id, subject: users.subject, email: users.email, name: users.name, role: users.role, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.subject, localSubject(email)));
  return row ? { ...row, role: row.role as Role } : null;
}

/** Nuovo account locale; null se l'email è già registrata. */
export async function createLocalAccount(db: Db, a: { email: string; name: string; role: Role; passwordHash: string }): Promise<LocalAccount | null> {
  const email = normalizeEmail(a.email);
  const [row] = await db
    .insert(users)
    .values({ subject: localSubject(email), email, name: a.name.trim(), role: a.role, passwordHash: a.passwordHash })
    .onConflictDoNothing({ target: users.subject })
    .returning({ id: users.id, subject: users.subject, email: users.email, name: users.name, role: users.role, passwordHash: users.passwordHash });
  return row ? { ...row, role: row.role as Role } : null;
}

/** Crea o aggiorna (nome, ruolo, password) un account locale: usato da `npm run user:add`. */
export async function upsertLocalAccount(db: Db, a: { email: string; name: string; role: Role; passwordHash: string }): Promise<"created" | "updated"> {
  const email = normalizeEmail(a.email);
  const existing = await findLocalAccount(db, email);
  if (!existing) {
    await createLocalAccount(db, a);
    return "created";
  }
  await db.update(users).set({ name: a.name.trim(), role: a.role, passwordHash: a.passwordHash }).where(eq(users.id, existing.id));
  return "updated";
}

export async function audit(db: Db, userId: number | null, action: string, detail: Record<string, unknown> = {}): Promise<void> {
  await db.insert(auditEvents).values({ userId, action, detail });
}

export interface RemovalPlan {
  /** account locali trovati, con quante ricerche hanno fatto */
  found: { id: number; email: string; name: string; role: Role; searches: number }[];
  /** email chieste ma senza un account con email e password */
  missing: string[];
  /** true se dopo l'eliminazione non resterebbe nessun admin locale */
  removesLastAdmin: boolean;
}

/** Cosa eliminerebbe `removeLocalAccounts`, senza toccare nulla. */
export async function planRemoval(db: Db, emails: string[]): Promise<RemovalPlan> {
  const subjects = [...new Set(emails.map(localSubject))];
  const rows = subjects.length
    ? await db.select({ id: users.id, email: users.email, name: users.name, role: users.role, subject: users.subject }).from(users).where(inArray(users.subject, subjects))
    : [];
  const found = await Promise.all(
    rows.map(async (r) => {
      const [c] = await db.select({ n: count() }).from(searches).where(eq(searches.userId, r.id));
      return { id: r.id, email: r.email, name: r.name, role: r.role as Role, searches: c?.n ?? 0 };
    }),
  );
  const foundSubjects = new Set(rows.map((r) => r.subject));
  const missing = subjects.filter((s) => !foundSubjects.has(s)).map((s) => s.slice("local:".length));
  let removesLastAdmin = false;
  if (found.some((f) => f.role === "admin")) {
    const ids = found.map((f) => f.id);
    const [left] = await db
      .select({ n: count() })
      .from(users)
      .where(and(eq(users.role, "admin"), like(users.subject, "local:%"), notInArray(users.id, ids)));
    removesLastAdmin = (left?.n ?? 0) === 0;
  }
  return { found, missing, removesLastAdmin };
}

/**
 * Elimina account con email e password. Le loro ricerche restano nello storico senza autore, oppure si eliminano con
 * `withSearches` (le offerte vanno via con la ricerca). Tutto in una transazione, con una riga di audit per account.
 */
export async function removeLocalAccounts(db: Db, ids: number[], opts: { withSearches?: boolean } = {}): Promise<number> {
  if (!ids.length) return 0;
  return db.transaction(async (tx) => {
    if (opts.withSearches) await tx.delete(searches).where(inArray(searches.userId, ids));
    else await tx.update(searches).set({ userId: null }).where(inArray(searches.userId, ids));
    const removed = await tx
      .delete(users)
      .where(and(inArray(users.id, ids), like(users.subject, "local:%")))
      .returning({ id: users.id, email: users.email, role: users.role });
    if (removed.length)
      await tx.insert(auditEvents).values(
        removed.map((r) => ({ userId: null, action: "user.removed", detail: { email: r.email, role: r.role, withSearches: !!opts.withSearches } })),
      );
    return removed.length;
  });
}

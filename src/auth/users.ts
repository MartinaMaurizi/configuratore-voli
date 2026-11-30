/**
 * Utenti e registro degli eventi di accesso.
 *
 * Due tipi di account nella stessa tabella, distinti dal `subject`:
 *  - Entra ID: subject = `oid` del tenant; nome, email e ruolo arrivano dal token e si aggiornano a ogni accesso;
 *  - email e password: subject = `local:<email>`; il database è la fonte del ruolo (lo cambia `npm run user:add`).
 */
import { eq } from "drizzle-orm";
import type { Role } from "../config.js";
import type { Db } from "../db/client.js";
import { auditEvents, users } from "../db/schema.js";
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

async function saveEntraUser(db: Db, p: Profile): Promise<Actor> {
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
 * chiamate non scrive dieci volte); se il profilo Entra cambia, salva subito. Con `fresh` (al login) rilegge sempre:
 * un cambio di ruolo di un account locale vale dal login successivo o, a sessione aperta, entro un minuto.
 */
export function actorLookup(db: Db, ttlMs = 60_000) {
  const recent = new Map<string, { actor: Actor; until: number }>();
  return async (p: Profile, opts: { fresh?: boolean } = {}): Promise<Actor | null> => {
    const hit = opts.fresh ? undefined : recent.get(p.subject);
    const same = hit && (isLocal(p.subject) || (hit.actor.email === p.email && hit.actor.name === p.name && hit.actor.role === p.role));
    if (hit && same && hit.until > Date.now()) return hit.actor;
    const actor = isLocal(p.subject) ? await touchLocalUser(db, p.subject) : await saveEntraUser(db, p);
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

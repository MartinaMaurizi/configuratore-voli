/** Utenti (una riga per account Entra, aggiornata a ogni accesso) e registro degli eventi di accesso. */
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

async function saveUser(db: Db, p: Profile): Promise<Actor> {
  const now = new Date();
  const [row] = await db
    .insert(users)
    .values({ subject: p.subject, email: p.email, name: p.name, role: p.role, lastSeenAt: now })
    .onConflictDoUpdate({ target: users.subject, set: { email: p.email, name: p.name, role: p.role, lastSeenAt: now } })
    .returning({ id: users.id });
  if (!row) throw new Error("salvataggio dell'utente non riuscito");
  return { id: row.id, email: p.email, name: p.name, role: p.role };
}

/**
 * Trasforma il profilo in sessione nell'utente del database. Tiene in memoria il risultato per un minuto, così una
 * pagina con dieci chiamate non scrive dieci volte; se il profilo cambia, salva subito.
 */
export function actorLookup(db: Db, ttlMs = 60_000) {
  const recent = new Map<string, { actor: Actor; until: number }>();
  return async (p: Profile): Promise<Actor> => {
    const hit = recent.get(p.subject);
    const same = hit && hit.actor.email === p.email && hit.actor.name === p.name && hit.actor.role === p.role;
    if (hit && same && hit.until > Date.now()) return hit.actor;
    const actor = await saveUser(db, p);
    recent.set(p.subject, { actor, until: Date.now() + ttlMs });
    return actor;
  };
}

export async function audit(db: Db, userId: number | null, action: string, detail: Record<string, unknown> = {}): Promise<void> {
  await db.insert(auditEvents).values({ userId, action, detail });
}

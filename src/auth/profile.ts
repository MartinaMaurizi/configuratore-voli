/**
 * Dal token di Entra (o di Keycloak, in fondo) al profilo dell'utente nell'app.
 *
 * Regole, nell'ordine:
 *  1. gli ospiti (claim `acct` = 1) non entrano; se c'è un gruppo obbligatorio, chi non ne fa parte non entra;
 *  2. un'email elencata in ADMIN_USERS è sempre admin;
 *  3. se il token ha gli App Roles (`roles`), decidono loro;
 *  4. altrimenti i gruppi configurati per admin e manager;
 *  5. in tutti gli altri casi: user.
 * Il profilo si ricalcola a ogni login, quindi un cambio di gruppo vale dal login successivo.
 */
import type { Role } from "../config.js";

/** I claim dell'id_token che usiamo (Entra ne manda altri). */
export interface Claims {
  sub: string;
  oid?: string;
  name?: string;
  email?: string;
  preferred_username?: string;
  roles?: string[];
  groups?: string[];
  acct?: number | string;
  /** presenti al posto di `groups` quando l'utente è in troppi gruppi */
  _claim_names?: unknown;
  [other: string]: unknown;
}

export interface AccessPolicy {
  requiredGroup?: string | undefined;
  adminGroup?: string | undefined;
  managerGroup?: string | undefined;
  adminUsers: readonly string[];
}

/** Il profilo che resta nel cookie di sessione. */
export interface Profile {
  /** identificativo stabile: `oid` di Entra (uguale in tutte le app del tenant) */
  subject: string;
  email: string;
  name: string;
  role: Role;
}

export class LoginRefused extends Error {}

const emailOf = (c: Claims) => (c.preferred_username ?? c.email ?? "").trim();

export function roleFor(c: Claims, policy: AccessPolicy, onGroupOverage?: (email: string) => void): Role {
  const email = emailOf(c).toLowerCase();
  if (email && policy.adminUsers.includes(email)) return "admin";

  if (Array.isArray(c.roles)) {
    const appRoles = new Set(c.roles.map((r) => String(r).trim().toLowerCase()));
    return appRoles.has("admin") ? "admin" : appRoles.has("manager") ? "manager" : "user";
  }

  const groups = Array.isArray(c.groups) ? c.groups : null;
  if (groups) {
    if (policy.adminGroup && groups.includes(policy.adminGroup)) return "admin";
    if (policy.managerGroup && groups.includes(policy.managerGroup)) return "manager";
  } else if (c._claim_names !== undefined) {
    // Entra non ha incluso i gruppi: senza App Roles non sappiamo il profilo, quindi il minimo
    onGroupOverage?.(email);
  }
  return "user";
}

export function profileFrom(c: Claims, policy: AccessPolicy, onGroupOverage?: (email: string) => void): Profile {
  if (c.acct !== undefined && String(c.acct).trim() === "1") throw new LoginRefused("Gli utenti ospiti non possono accedere.");
  if (policy.requiredGroup && !(Array.isArray(c.groups) && c.groups.includes(policy.requiredGroup)))
    throw new LoginRefused("Il tuo account non è abilitato a questa applicazione.");
  return { subject: c.oid ?? c.sub, email: emailOf(c), name: c.name ?? "", role: roleFor(c, policy, onGroupOverage) };
}

/** Dopo il login si torna solo a un percorso di questa app (mai a un altro sito, nemmeno con `//host`). */
export function localPath(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return undefined;
  return /^[\w\-./?=&%]+$/.test(value) ? value : undefined;
}

/**
 * Da un id_token di Keycloak al profilo. Differenze da Entra:
 *  - subject `keycloak:<sub>`: non si confonde con un oid di Entra né con un account locale (`local:`);
 *  - serve un'email verificata (con un'email non verificata chiunque potrebbe spacciarsi per un admin di ADMIN_USERS);
 *  - il ruolo viene dai ruoli del realm (`roles`, mapper nel realm: deploy/keycloak/realm-voli.json), non dai gruppi.
 */
export function profileFromKeycloak(c: Claims, adminUsers: readonly string[]): Profile {
  const email = typeof c.email === "string" ? c.email.trim() : "";
  if (!email) throw new LoginRefused("Il tuo account Keycloak non ha un'email: chiedi all'amministratore di aggiungerla.");
  if (c.email_verified !== true) throw new LoginRefused("L'email del tuo account Keycloak non è verificata.");
  const role = roleFor({ sub: c.sub, preferred_username: email, ...(Array.isArray(c.roles) ? { roles: c.roles } : {}) }, { adminUsers });
  return { subject: `keycloak:${c.sub}`, email, name: c.name ?? "", role };
}

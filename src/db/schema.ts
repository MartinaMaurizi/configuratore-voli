import { sql } from "drizzle-orm";
import { boolean, char, date, index, integer, jsonb, pgTable, real, serial, text, timestamp, unique, uuid, varchar } from "drizzle-orm/pg-core";
import type { RankedOffer } from "../flights/compare.js";

/** Utenti: la riga segue il token Entra (nome, email, ruolo aggiornati a ogni accesso). */
export const users = pgTable(
  "users",
  {
    id: serial("id").primaryKey(),
    subject: varchar("subject", { length: 200 }).notNull().unique(), // oid Entra
    email: varchar("email", { length: 200 }).notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    role: varchar("role", { length: 20 }).notNull(),
    /** solo per gli account con email e password (subject `local:<email>`); hash scrypt, mai la password */
    passwordHash: text("password_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("users_email_idx").on(t.email)],
);

/** Accessi e accessi negati. Nessuna foreign key: l'audit sopravvive a ciò che descrive. */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: serial("id").primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    userId: integer("user_id"),
    action: varchar("action", { length: 60 }).notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [index("audit_at_idx").on(t.at)],
);

/**
 * Tentativi di accesso falliti, per il limite ai tentativi. Nel database (non in memoria) perché valga per tutte le
 * copie dell'app dietro il bilanciatore. Le righe più vecchie della finestra si cancellano da sole.
 */
export const loginFailures = pgTable(
  "login_failures",
  {
    id: serial("id").primaryKey(),
    /** "a|<ip>|<email>" (una persona) oppure "i|<ip>" (molte email dallo stesso IP) */
    key: varchar("key", { length: 300 }).notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("login_failures_key_at_idx").on(t.key, t.at)],
);

/** Una ricerca eseguita (anche fallita): i parametri, chi l'ha servita, l'esito in sintesi. */
export const searches = pgTable(
  "searches",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** chi l'ha fatta (null per le ricerche fatte prima del login) */
    userId: integer("user_id").references(() => users.id),
    provider: text("provider").notNull(),
    testData: boolean("test_data").notNull().default(false),
    origin: char("origin", { length: 3 }).notNull(),
    destination: char("destination", { length: 3 }).notNull(),
    departDate: date("depart_date").notNull(),
    returnDate: date("return_date"),
    adults: integer("adults").notNull(),
    children: integer("children").notNull(),
    cabin: text("cabin").notNull(),
    maxStops: integer("max_stops"),
    offerCount: integer("offer_count").notNull().default(0),
    minPriceCents: integer("min_price_cents"),
    currency: char("currency", { length: 3 }),
    durationMs: integer("duration_ms").notNull(),
    error: text("error"),
  },
  (t) => [
    index("searches_route_idx").on(t.origin, t.destination, t.createdAt),
    index("searches_created_idx").on(t.createdAt),
    index("searches_user_idx").on(t.userId, t.createdAt),
  ],
);

/** Le offerte ricevute, normalizzate e già classificate: lo storico non dipende dal fornitore né da ricalcoli. */
export const offers = pgTable(
  "offers",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    searchId: uuid("search_id").notNull().references(() => searches.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    providerOfferId: text("provider_offer_id").notNull(),
    totalCents: integer("total_cents").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    carrierCode: text("carrier_code").notNull(),
    carrierName: text("carrier_name").notNull(),
    totalDurationMin: integer("total_duration_min").notNull(),
    stops: integer("stops").notNull(),
    score: real("score").notNull(),
    data: jsonb("data").$type<RankedOffer>().notNull(),
  },
  (t) => [index("offers_search_idx").on(t.searchId, t.position)],
);

/**
 * Voli preferiti: privati, ognuno vede solo i propri (anche manager e admin). Puntano all'offerta salvata, quindi
 * mostrano il prezzo del momento della ricerca. Spariscono con l'utente o con la ricerca da cui vengono.
 */
export const favorites = pgTable(
  "favorites",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    offerId: uuid("offer_id").notNull().references(() => offers.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("favorites_user_offer_unique").on(t.userId, t.offerId), index("favorites_user_idx").on(t.userId, t.createdAt)],
);

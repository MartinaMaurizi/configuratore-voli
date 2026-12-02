/**
 * Voli preferiti. Regole (lato server, la pagina non conta):
 *  - i preferiti sono privati: ognuno vede e cancella solo i propri, anche manager e admin;
 *  - si può salvare un volo solo da una ricerca che si può vedere (le proprie; manager e admin: tutte);
 *  - un preferito altrui o inesistente risponde come se non ci fosse (404), senza indizi.
 */
import { and, count, desc, eq } from "drizzle-orm";
import { seesAll, type Actor } from "../auth/users.js";
import type { Db } from "../db/client.js";
import { favorites, offers, searches } from "../db/schema.js";
import type { RankedOffer } from "./compare.js";
import type { ProviderInfo, SearchRequest } from "./types.js";

/** Tetto per utente: i preferiti sono una lista da consultare, non un archivio. */
export const MAX_FAVORITES = 200;

export interface Favorite {
  id: string;
  createdAt: string;
  searchId: string;
  /** quando è stata fatta la ricerca: il prezzo è quello di quel momento */
  searchedAt: string;
  provider: ProviderInfo;
  request: SearchRequest;
  offer: RankedOffer;
}

export class FavoritesFull extends Error {}

/** I preferiti dell'utente, i più recenti per primi; con `searchId` solo quelli di una ricerca. */
export async function listFavorites(
  db: Db,
  actor: Actor,
  providerLabel: (id: string) => ProviderInfo,
  opts: { searchId?: string } = {},
): Promise<Favorite[]> {
  const rows = await db
    .select({ f: favorites, data: offers.data, s: searches })
    .from(favorites)
    .innerJoin(offers, eq(offers.id, favorites.offerId))
    .innerJoin(searches, eq(searches.id, offers.searchId))
    .where(and(eq(favorites.userId, actor.id), opts.searchId ? eq(searches.id, opts.searchId) : undefined))
    .orderBy(desc(favorites.createdAt))
    .limit(MAX_FAVORITES);
  return rows.map(({ f, data, s }) => ({
    id: f.id,
    createdAt: f.createdAt.toISOString(),
    searchId: s.id,
    searchedAt: s.createdAt.toISOString(),
    provider: { ...providerLabel(s.provider), testData: s.testData },
    request: {
      origin: s.origin,
      destination: s.destination,
      departDate: s.departDate,
      returnDate: s.returnDate,
      adults: s.adults,
      children: s.children,
      cabin: s.cabin as SearchRequest["cabin"],
      maxStops: s.maxStops,
    },
    offer: data,
  }));
}

/**
 * Salva un volo di una ricerca tra i preferiti. Null se la ricerca o il volo non esistono o la ricerca non è visibile.
 * Se è già tra i preferiti restituisce quello esistente (`created: false`).
 */
export async function addFavorite(db: Db, actor: Actor, searchId: string, providerOfferId: string): Promise<{ id: string; created: boolean } | null> {
  const [hit] = await db
    .select({ offerId: offers.id, owner: searches.userId })
    .from(offers)
    .innerJoin(searches, eq(searches.id, offers.searchId))
    .where(and(eq(offers.searchId, searchId), eq(offers.providerOfferId, providerOfferId)))
    .limit(1);
  if (!hit || (!seesAll(actor) && hit.owner !== actor.id)) return null;

  const existing = async () =>
    (await db.select({ id: favorites.id }).from(favorites).where(and(eq(favorites.userId, actor.id), eq(favorites.offerId, hit.offerId))))[0];
  const already = await existing();
  if (already) return { id: already.id, created: false };

  const [n] = await db.select({ n: count() }).from(favorites).where(eq(favorites.userId, actor.id));
  if ((n?.n ?? 0) >= MAX_FAVORITES) throw new FavoritesFull(`Hai già ${MAX_FAVORITES} preferiti: togline qualcuno prima di aggiungerne altri.`);

  // due clic quasi insieme (o due copie dell'app): il vincolo unico tiene una riga sola
  const [row] = await db.insert(favorites).values({ userId: actor.id, offerId: hit.offerId }).onConflictDoNothing().returning({ id: favorites.id });
  if (row) return { id: row.id, created: true };
  const now = await existing();
  return now ? { id: now.id, created: false } : null;
}

/** Toglie un preferito; false se non esiste o non è dell'utente. */
export async function removeFavorite(db: Db, actor: Actor, id: string): Promise<boolean> {
  const gone = await db
    .delete(favorites)
    .where(and(eq(favorites.id, id), eq(favorites.userId, actor.id)))
    .returning({ id: favorites.id });
  return gone.length > 0;
}

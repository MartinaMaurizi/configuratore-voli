import { and, desc, eq, sql } from "drizzle-orm";
import { seesAll, type Actor } from "../auth/users.js";
import type { Db } from "../db/client.js";
import { offers, searches, users } from "../db/schema.js";
import { rankOffers, type RankedOffer } from "./compare.js";
import { ProviderError, type FlightProvider, type ProviderInfo, type SearchRequest } from "./types.js";

export interface SearchResult {
  id: string;
  createdAt: string;
  provider: ProviderInfo;
  request: SearchRequest;
  offers: RankedOffer[];
  error: string | null;
  /** chi l'ha fatta (nome), null per le ricerche precedenti al login */
  by: string | null;
}

export type SearchRow = typeof searches.$inferSelect;

const requestOf = (s: SearchRow): SearchRequest => ({
  origin: s.origin,
  destination: s.destination,
  departDate: s.departDate,
  returnDate: s.returnDate,
  adults: s.adults,
  children: s.children,
  cabin: s.cabin as SearchRequest["cabin"],
  maxStops: s.maxStops,
});

/**
 * Esegue la ricerca sul fornitore, classifica le offerte e salva tutto in una transazione. Anche le ricerche fallite
 * si salvano (con l'errore): lo storico mostra cosa è stato provato. Gli errori del fornitore tornano al chiamante.
 */
export async function runSearch(db: Db, actor: Actor, provider: FlightProvider, req: SearchRequest, signal?: AbortSignal): Promise<SearchResult> {
  const t0 = performance.now();
  let ranked: RankedOffer[] = [];
  let error: ProviderError | null = null;
  try {
    ranked = rankOffers(await provider.search(req, signal));
  } catch (e) {
    error = e instanceof ProviderError ? e : new ProviderError("Errore inatteso durante la ricerca.");
    if (!(e instanceof ProviderError)) console.error("ricerca voli:", e);
  }
  const durationMs = Math.round(performance.now() - t0);

  const row = await db.transaction(async (tx) => {
    const [s] = await tx
      .insert(searches)
      .values({
        userId: actor.id,
        provider: provider.info.id,
        testData: provider.info.testData,
        origin: req.origin,
        destination: req.destination,
        departDate: req.departDate,
        returnDate: req.returnDate,
        adults: req.adults,
        children: req.children,
        cabin: req.cabin,
        maxStops: req.maxStops,
        offerCount: ranked.length,
        minPriceCents: ranked.length ? Math.min(...ranked.map((o) => o.totalCents)) : null,
        currency: ranked[0]?.currency ?? null,
        durationMs,
        error: error?.message ?? null,
      })
      .returning();
    if (ranked.length)
      await tx.insert(offers).values(
        ranked.map((o, position) => ({
          searchId: s!.id,
          position,
          providerOfferId: o.providerOfferId,
          totalCents: o.totalCents,
          currency: o.currency,
          carrierCode: o.carrierCode,
          carrierName: o.carrierName,
          totalDurationMin: o.totalDurationMin,
          stops: o.totalStops,
          score: o.score,
          data: o,
        })),
      );
    return s!;
  });

  if (error) throw Object.assign(error, { searchId: row.id });
  return { id: row.id, createdAt: row.createdAt.toISOString(), provider: provider.info, request: req, offers: ranked, error: null, by: actor.name || actor.email };
}

/** Una ricerca con le sue offerte; null se non esiste o se non è visibile all'utente (stessa risposta: niente indizi). */
export async function getSearch(db: Db, actor: Actor, id: string, providerLabel: (id: string) => ProviderInfo): Promise<SearchResult | null> {
  const [row] = await db
    .select({ s: searches, by: users.name, byEmail: users.email })
    .from(searches)
    .leftJoin(users, eq(users.id, searches.userId))
    .where(eq(searches.id, id));
  if (!row) return null;
  const s = row.s;
  if (!seesAll(actor) && s.userId !== actor.id) return null;
  const rows = await db.select({ data: offers.data }).from(offers).where(eq(offers.searchId, id)).orderBy(offers.position);
  return {
    id: s.id,
    createdAt: s.createdAt.toISOString(),
    provider: { ...providerLabel(s.provider), testData: s.testData },
    request: requestOf(s),
    offers: rows.map((r) => r.data),
    error: s.error,
    by: row.by || row.byEmail || null,
  };
}

/** Storico: un user vede le proprie ricerche, manager e admin quelle di tutti (`mine` per restringere alle proprie). */
export async function listSearches(db: Db, actor: Actor, opts: { limit: number; origin?: string; destination?: string; mine?: boolean }) {
  const onlyMine = opts.mine || !seesAll(actor);
  const where = and(
    onlyMine ? eq(searches.userId, actor.id) : undefined,
    opts.origin ? eq(searches.origin, opts.origin) : undefined,
    opts.destination ? eq(searches.destination, opts.destination) : undefined,
  );
  const rows = await db
    .select({ s: searches, by: users.name, byEmail: users.email })
    .from(searches)
    .leftJoin(users, eq(users.id, searches.userId))
    .where(where)
    .orderBy(desc(searches.createdAt))
    .limit(opts.limit);
  return rows.map(({ s, by, byEmail }) => ({
    id: s.id,
    createdAt: s.createdAt.toISOString(),
    provider: s.provider,
    testData: s.testData,
    request: requestOf(s),
    offerCount: s.offerCount,
    minPriceCents: s.minPriceCents,
    currency: s.currency,
    error: s.error,
    mine: s.userId === actor.id,
    by: by || byEmail || null,
  }));
}

/**
 * Andamento del prezzo su una tratta: per ogni data di partenza cercata, il prezzo minimo trovato in ogni giorno
 * di ricerca (solo ricerche riuscite, stessa classe). Serve a vedere se conviene aspettare o prenotare.
 * Usa le ricerche di tutti: sono prezzi di mercato, senza dati personali (chi ha cercato non compare).
 */
export async function priceHistory(db: Db, origin: string, destination: string, cabin: string) {
  const day = sql<string>`to_char(${searches.createdAt} at time zone 'Europe/Rome', 'YYYY-MM-DD')`;
  const rows = await db
    .select({
      departDate: searches.departDate,
      returnDate: searches.returnDate,
      searchedOn: day,
      minPriceCents: sql<number>`min(${searches.minPriceCents})`.mapWith(Number),
      currency: sql<string>`min(${searches.currency})`,
    })
    .from(searches)
    .where(
      and(
        eq(searches.origin, origin),
        eq(searches.destination, destination),
        eq(searches.cabin, cabin),
        sql`${searches.minPriceCents} is not null`,
      ),
    )
    .groupBy(searches.departDate, searches.returnDate, day)
    .orderBy(searches.departDate, day);
  return rows;
}

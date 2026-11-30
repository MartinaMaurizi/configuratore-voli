import type { FlightOffer } from "./types.js";

/**
 * Confronto delle offerte: calcolato sul server e salvato con la ricerca, così storico e pagina dicono la stessa cosa.
 * «Migliore» = punteggio pesato di prezzo (60%), durata (30%) e scali (10%), ciascuno normalizzato tra min e max
 * delle offerte della stessa ricerca (0 = il migliore). A parità vince il prezzo più basso.
 */
export const WEIGHTS = { price: 0.6, duration: 0.3, stops: 0.1 } as const;

export type Badge = "best" | "cheapest" | "fastest";

export interface RankedOffer extends FlightOffer {
  totalDurationMin: number;
  totalStops: number;
  score: number;
  badges: Badge[];
}

export const totalDuration = (o: FlightOffer) => o.slices.reduce((n, s) => n + s.durationMin, 0);
export const totalStops = (o: FlightOffer) => o.slices.reduce((n, s) => n + s.stops, 0);

const norm = (v: number, min: number, max: number) => (max === min ? 0 : (v - min) / (max - min));

/** Offerte ordinate dalla migliore, con punteggio ed etichette. Valute diverse non si confrontano: si tiene la prevalente. */
export function rankOffers(offers: FlightOffer[]): RankedOffer[] {
  if (!offers.length) return [];
  const byCur = new Map<string, number>();
  for (const o of offers) byCur.set(o.currency, (byCur.get(o.currency) ?? 0) + 1);
  const currency = [...byCur.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  const list = offers.filter((o) => o.currency === currency).map((o) => ({ ...o, totalDurationMin: totalDuration(o), totalStops: totalStops(o) }));

  const range = (f: (x: (typeof list)[number]) => number) => [Math.min(...list.map(f)), Math.max(...list.map(f))] as const;
  const [pMin, pMax] = range((x) => x.totalCents);
  const [dMin, dMax] = range((x) => x.totalDurationMin);
  const [sMin, sMax] = range((x) => x.totalStops);

  const ranked: RankedOffer[] = list.map((x) => ({
    ...x,
    score:
      WEIGHTS.price * norm(x.totalCents, pMin, pMax) +
      WEIGHTS.duration * norm(x.totalDurationMin, dMin, dMax) +
      WEIGHTS.stops * norm(x.totalStops, sMin, sMax),
    badges: [],
  }));
  ranked.sort((a, b) => a.score - b.score || a.totalCents - b.totalCents || a.totalDurationMin - b.totalDurationMin);
  ranked[0]!.badges.push("best");
  // una sola etichetta per tipo: la prima nell'ordine (a parità, quella col punteggio migliore)
  ranked.find((x) => x.totalCents === pMin)!.badges.push("cheapest");
  ranked.find((x) => x.totalDurationMin === dMin)!.badges.push("fastest");
  return ranked;
}

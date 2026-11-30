import { airport, distanceKm, type Airport } from "../airports.js";
import { ProviderError, type Cabin, type FlightOffer, type FlightProvider, type SearchRequest, type Segment, type Slice } from "../types.js";

/**
 * Fornitore di DATI DI PROVA: nessuna chiamata di rete. Deterministico (stessa ricerca → stessi voli, utile per test
 * e demo), ma plausibile: durate dalla distanza reale, scali su hub sensati, prezzo per classe, scali e anticipo.
 * Compagnie inventate, perché nessuno scambi questi prezzi per offerte vere.
 */
const CARRIERS = [
  { code: "X1", name: "Aurora Air" },
  { code: "X2", name: "Vela Airways" },
  { code: "X3", name: "Levante Air" },
  { code: "X4", name: "Boreal Jet" },
  { code: "X5", name: "Orizzonte Airlines" },
  { code: "X6", name: "Polaris Wings" },
] as const;

const HUBS = ["FRA", "MUC", "AMS", "CDG", "ZRH", "VIE", "IST", "LHR", "MAD", "FCO", "DXB", "DOH", "JFK", "SIN"];
const CABIN_FACTOR: Record<Cabin, number> = { economy: 1, premium_economy: 1.7, business: 3.6, first: 6 };

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** mulberry32: generatore pseudo-casuale con seme. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
/** Fuso approssimato dalla longitudine: basta a dare orari d'arrivo credibili nei dati di prova. */
const tz = (a: Airport) => Math.round(a.lon / 15);
/** minuti dalla mezzanotte UTC del giorno `date` → ora locale ISO dell'aeroporto */
function localIso(date: string, utcMin: number, a: Airport): string {
  const d = new Date(Date.parse(`${date}T00:00:00Z`) + (utcMin + tz(a) * 60) * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00`;
}
const flightMin = (km: number) => Math.round((km / 820) * 60 + 35);

function pickHubs(o: Airport, d: Airport, n: number, r: () => number): Airport[] {
  const direct = distanceKm(o, d);
  const cands = HUBS.filter((c) => c !== o.code && c !== d.code)
    .map((c) => airport(c)!)
    .map((h) => ({ h, detour: (distanceKm(o, h) + distanceKm(h, d)) / direct }))
    .sort((x, y) => x.detour - y.detour)
    .slice(0, 4);
  const first = cands[Math.floor(r() * cands.length)]!.h;
  if (n === 1) return [first];
  const second = cands.filter((c) => c.h.code !== first.code)[0]!.h;
  // il secondo hub sta dalla parte della destinazione
  return distanceKm(first, d) > distanceKm(second, d) ? [first, second] : [second, first];
}

function makeSlice(o: Airport, d: Airport, date: string, stops: number, carrier: (typeof CARRIERS)[number], r: () => number): Slice {
  const points = [o, ...(stops ? pickHubs(o, d, stops, r) : []), d];
  // partenza locale tra le 6:00 e le 21:55
  let t = 6 * 60 + Math.floor(r() * 192) * 5 - tz(o) * 60;
  const segments: Segment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i]!, to = points[i + 1]!;
    if (i > 0) t += 50 + Math.floor(r() * 39) * 5; // coincidenza 50–240 min
    const dur = flightMin(distanceKm(from, to));
    segments.push({
      from: from.code,
      to: to.code,
      departAt: localIso(date, t, from),
      arriveAt: localIso(date, t + dur, to),
      carrierCode: carrier.code,
      carrierName: carrier.name,
      flightNumber: `${carrier.code}${100 + Math.floor(r() * 8900)}`,
      durationMin: dur,
    });
    t += dur;
  }
  const first = segments[0]!, last = segments[segments.length - 1]!;
  const startUtc = Date.parse(`${first.departAt}Z`) - tz(o) * 3_600_000;
  const endUtc = Date.parse(`${last.arriveAt}Z`) - tz(d) * 3_600_000;
  return { from: o.code, to: d.code, departAt: first.departAt, arriveAt: last.arriveAt, durationMin: Math.round((endUtc - startUtc) / 60_000), stops, segments };
}

export function createMockProvider(opts: { today?: () => Date } = {}): FlightProvider {
  const today = opts.today ?? (() => new Date());
  return {
    info: { id: "mock", label: "Dati di prova", testData: true },
    async search(req: SearchRequest): Promise<FlightOffer[]> {
      const o = airport(req.origin), d = airport(req.destination);
      for (const [code, a] of [[req.origin, o], [req.destination, d]] as const)
        if (!a) throw new ProviderError(`L'aeroporto ${code} non è nei dati di prova: scegline uno dai suggerimenti.`, 400);
      const r = rng(hash(JSON.stringify([req.origin, req.destination, req.departDate, req.returnDate, req.cabin])));
      const km = distanceKm(o!, d!);
      const directOk = km < 7000 || r() < 0.5;
      const allowed = [0, 1, 2].filter((s) => (req.maxStops === null || s <= req.maxStops) && (s > 0 || directOk));
      if (!allowed.length) return [];
      const daysAhead = (Date.parse(`${req.departDate}T00:00:00Z`) - today().getTime()) / 86_400_000;
      const urgency = daysAhead < 7 ? 1.5 : daysAhead < 21 ? 1.2 : 1;
      const paxFactor = req.adults + req.children * 0.75;

      const count = 8 + Math.floor(r() * 7);
      const offers: FlightOffer[] = [];
      for (let k = 0; k < count; k++) {
        const carrier = CARRIERS[Math.floor(r() * CARRIERS.length)]!;
        // più voli diretti quando sono ammessi, poi uno scalo, raramente due
        const w = r();
        const stops = allowed.includes(0) && w < 0.45 ? 0 : allowed.includes(1) && w < 0.9 ? 1 : allowed[allowed.length - 1]!;
        const slices = [makeSlice(o!, d!, req.departDate, stops, carrier, r)];
        if (req.returnDate) slices.push(makeSlice(d!, o!, req.returnDate, stops, carrier, r));
        const stopFactor = stops === 0 ? 1.15 : stops === 1 ? 0.95 : 0.85;
        const perSlice = (35 + 0.075 * km) * CABIN_FACTOR[req.cabin] * stopFactor * (0.75 + r() * 0.7) * urgency;
        const total = perSlice * slices.length * (slices.length > 1 ? 0.95 : 1) * paxFactor;
        const premium = req.cabin === "business" || req.cabin === "first";
        offers.push({
          providerOfferId: `mock_${hash(JSON.stringify(req))}_${k}`,
          totalCents: Math.round(total * 100),
          currency: "EUR",
          carrierCode: carrier.code,
          carrierName: carrier.name,
          slices,
          baggage: { carryOn: 1, checked: premium ? 2 : r() < 0.5 ? 1 : 0 },
          refundable: premium || r() < 0.2,
        });
      }
      return offers;
    },
  };
}

/**
 * Adattatore SerpApi per i dati di Google Flights (https://serpapi.com/google-flights-api).
 *
 * Chiamata: GET https://serpapi.com/search?engine=google_flights&…&api_key=…
 * - Solo andata: una chiamata (type=2).
 * - Andata e ritorno (type=1): la prima chiamata restituisce solo le andate, ciascuna col prezzo dell'intero viaggio
 *   e un `departure_token`; i ritorni di un'andata richiedono una seconda chiamata con quel token. Qui si chiedono i
 *   ritorni delle `returnOptions` andate migliori (default 3) e si compongono offerte complete andata + ritorno:
 *   una ricerca andata e ritorno consuma quindi 1 + returnOptions ricerche del piano SerpApi.
 *
 * Bagaglio e rimborsabilità Google Flights li dà solo come testo libero: restano "non disponibili".
 * NOTA: SerpApi legge le pagine di Google Flights; i termini d'uso di Google restano una zona grigia. Uso dimostrativo.
 */
import { createHash } from "node:crypto";
import { ProviderError, type Cabin, type FlightOffer, type FlightProvider, type SearchRequest, type Segment, type Slice } from "../types.js";

export interface SerpApiOptions {
  apiKey: string;
  /** quante andate completare col ritorno (andata e ritorno); 1–5 */
  returnOptions?: number;
  currency?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

// ── forma della risposta (solo i campi usati) ──
interface GAirport { id: string; name?: string; time: string }
interface GFlight {
  departure_airport: GAirport;
  arrival_airport: GAirport;
  duration: number;
  airline: string;
  flight_number: string;
  travel_class?: string;
}
export interface GItinerary {
  flights: GFlight[];
  total_duration: number;
  price?: number;
  type?: string;
  departure_token?: string;
  booking_token?: string;
}
export interface GResponse {
  best_flights?: GItinerary[];
  other_flights?: GItinerary[];
  error?: string;
  search_metadata?: { status?: string };
}

const CLASS: Record<Cabin, string> = { economy: "1", premium_economy: "2", business: "3", first: "4" };
/** nostro massimo di scali → filtro `stops` di Google Flights (0 = qualsiasi, 1 = diretto, 2 = max 1, 3 = max 2) */
const stopsParam = (maxStops: number | null) => (maxStops === null ? "0" : String(maxStops + 1));

/** "2026-03-03 10:10" → "2026-03-03T10:10:00" (ora locale dell'aeroporto, come gli altri fornitori) */
export const isoLocal = (t: string) => `${t.trim().replace(" ", "T")}:00`;
/** "AZ 204" → { code: "AZ", number: "AZ204" } */
function flightNo(raw: string): { code: string; number: string } {
  const compact = raw.replace(/\s+/g, "");
  return { code: /^[A-Z0-9]{2}/.exec(compact)?.[0] ?? "", number: compact };
}

export function mapSlice(it: GItinerary): Slice {
  if (!it.flights?.length) throw new ProviderError("risposta del fornitore senza voli");
  const segments: Segment[] = it.flights.map((f) => {
    const no = flightNo(f.flight_number ?? "");
    return {
      from: f.departure_airport.id,
      to: f.arrival_airport.id,
      departAt: isoLocal(f.departure_airport.time),
      arriveAt: isoLocal(f.arrival_airport.time),
      carrierCode: no.code,
      carrierName: f.airline,
      flightNumber: no.number,
      durationMin: f.duration,
    };
  });
  const first = segments[0]!;
  const last = segments[segments.length - 1]!;
  return {
    from: first.from,
    to: last.to,
    departAt: first.departAt,
    arriveAt: last.arriveAt,
    durationMin: it.total_duration ?? segments.reduce((n, s) => n + s.durationMin, 0),
    stops: segments.length - 1,
    segments,
  };
}

/** Compagnia dell'offerta: quella di tutti i voli, oppure "A + B" se sono diverse. */
function carrierOf(slices: Slice[]): { code: string; name: string } {
  const names = [...new Set(slices.flatMap((s) => s.segments.map((g) => g.carrierName)))];
  const codes = [...new Set(slices.flatMap((s) => s.segments.map((g) => g.carrierCode)))];
  return { code: codes.length === 1 ? codes[0]! : "", name: names.join(" + ") };
}

export function mapOffer(slicesIt: GItinerary[], price: number, currency: string): FlightOffer {
  const slices = slicesIt.map(mapSlice);
  const carrier = carrierOf(slices);
  const key = slicesIt.map((s) => s.booking_token ?? s.departure_token ?? s.flights.map((f) => f.flight_number + f.departure_airport.time).join()).join("|");
  return {
    providerOfferId: `serp_${createHash("sha256").update(key).digest("hex").slice(0, 24)}`,
    totalCents: Math.round(price * 100),
    currency,
    carrierCode: carrier.code,
    carrierName: carrier.name,
    slices,
    baggage: { carryOn: null, checked: null },
    refundable: null,
  };
}

const itineraries = (r: GResponse) => [...(r.best_flights ?? []), ...(r.other_flights ?? [])];
/** Google Flights "nessun risultato" arriva come errore: per noi è una lista vuota. */
const noResults = (msg: string) => /hasn't returned any results|no results/i.test(msg);

export function createSerpApiProvider(opts: SerpApiOptions): FlightProvider {
  const base = opts.baseUrl ?? "https://serpapi.com/search";
  const doFetch = opts.fetch ?? fetch;
  const currency = opts.currency ?? "EUR";
  const returnOptions = Math.min(5, Math.max(1, opts.returnOptions ?? 3));

  async function call(params: Record<string, string>, signal?: AbortSignal): Promise<GResponse> {
    const qs = new URLSearchParams({ engine: "google_flights", hl: "it", gl: "it", currency, ...params, api_key: opts.apiKey });
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 45_000);
    let res: Response;
    try {
      res = await doFetch(`${base}?${qs}`, { headers: { Accept: "application/json" }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    } catch (e) {
      if (signal?.aborted) throw new ProviderError("Ricerca annullata.", 499);
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      throw new ProviderError(timedOut ? "Google Flights non ha risposto in tempo: riprova." : "Servizio voli non raggiungibile.", 504);
    }
    const body = (await res.json().catch(() => null)) as GResponse | null;
    const message = body?.error ?? "";
    if (message && noResults(message)) return {};
    if (res.status === 401 || /invalid api key/i.test(message)) throw new ProviderError("Chiave SerpApi non valida: controlla SERPAPI_KEY nel file .env.", 502);
    if (res.status === 429 || /run out of searches|plan.*limit|searches per/i.test(message))
      throw new ProviderError("Ricerche SerpApi esaurite per questo periodo: riprova più tardi o cambia piano.", 503);
    if (!res.ok || message) {
      // il messaggio di SerpApi spiega i parametri sbagliati; non contiene la chiave (è nella query, mai nella risposta)
      throw new ProviderError(message ? `Google Flights ha rifiutato la ricerca: ${message}` : `Errore del servizio voli (${res.status}).`, res.status >= 500 ? 502 : 400);
    }
    return body ?? {};
  }

  return {
    info: { id: "serpapi", label: "Google Flights (SerpApi)", testData: false },
    async search(req: SearchRequest, signal?: AbortSignal): Promise<FlightOffer[]> {
      const common = {
        departure_id: req.origin,
        arrival_id: req.destination,
        outbound_date: req.departDate,
        adults: String(req.adults),
        children: String(req.children),
        travel_class: CLASS[req.cabin],
        stops: stopsParam(req.maxStops),
      };

      if (!req.returnDate) {
        const out = await call({ ...common, type: "2" }, signal);
        return itineraries(out)
          .filter((it) => typeof it.price === "number")
          .map((it) => mapOffer([it], it.price!, currency));
      }

      const roundTrip = { ...common, type: "1", return_date: req.returnDate };
      const outbound = itineraries(await call(roundTrip, signal)).filter((it) => it.departure_token);
      // i ritorni delle andate migliori (Google le ordina già: prima best_flights), in parallelo
      const chosen = outbound.slice(0, returnOptions);
      const returns = await Promise.all(chosen.map((it) => call({ ...roundTrip, departure_token: it.departure_token! }, signal)));
      return chosen.flatMap((out, i) =>
        itineraries(returns[i]!)
          // il prezzo nella risposta dei ritorni è il totale andata + ritorno
          .filter((back) => typeof back.price === "number")
          .map((back) => mapOffer([out, back], back.price!, currency)),
      );
    },
  };
}

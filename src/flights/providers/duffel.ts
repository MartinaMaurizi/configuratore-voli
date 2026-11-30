import { ProviderError, type FlightOffer, type FlightProvider, type SearchRequest, type Segment, type Slice } from "../types.js";

/**
 * Adattatore Duffel (https://duffel.com/docs/api, versione v2): ricerca con POST /air/offer_requests?return_offers=true.
 * Serve un token (DUFFEL_TOKEN): quelli "duffel_test_…" danno la compagnia di prova Duffel Airways, senza costi.
 * Solo ricerca: niente ordini né pagamenti.
 *
 * NOTA: mappatura scritta sulla documentazione e provata con una risposta d'esempio (test/duffel.test.ts);
 * va verificata con un token vero prima dell'uso.
 */
export interface DuffelOptions {
  token: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** età usata per i bambini: Duffel vuole l'età, non il tipo "child" */
  childAge?: number;
}

// Solo i campi che usiamo della risposta Duffel.
interface DPlace { iata_code: string }
interface DCarrier { iata_code: string | null; name: string }
interface DSegment {
  origin: DPlace;
  destination: DPlace;
  departing_at: string;
  arriving_at: string;
  duration: string | null;
  marketing_carrier: DCarrier;
  marketing_carrier_flight_number: string;
  passengers?: { baggages?: { type: "checked" | "carry_on"; quantity: number }[] }[];
}
interface DSlice { origin: DPlace; destination: DPlace; duration: string | null; segments: DSegment[] }
export interface DOffer {
  id: string;
  total_amount: string;
  total_currency: string;
  owner: DCarrier;
  slices: DSlice[];
  conditions?: { refund_before_departure?: { allowed: boolean } | null } | null;
}

/** "PT1H35M" / "P1DT2H" → minuti; null se manca o non si legge. */
export function isoDurationMin(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(s);
  if (!m) return null;
  return Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** Importo decimale "1234.5" → centesimi interi, senza errori di virgola mobile. */
export function toCents(amount: string): number {
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (!m) throw new ProviderError(`importo non valido dal fornitore: ${amount}`);
  const cents = Number(m[2]) * 100 + Number((m[3] ?? "0").padEnd(2, "0"));
  return m[1] ? -cents : cents;
}

const minutesBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 60_000);

export function mapDuffelOffer(o: DOffer): FlightOffer {
  const slices: Slice[] = o.slices.map((s) => {
    const segments: Segment[] = s.segments.map((g) => ({
      from: g.origin.iata_code,
      to: g.destination.iata_code,
      departAt: g.departing_at,
      arriveAt: g.arriving_at,
      carrierCode: g.marketing_carrier.iata_code ?? "",
      carrierName: g.marketing_carrier.name,
      flightNumber: `${g.marketing_carrier.iata_code ?? ""}${g.marketing_carrier_flight_number}`,
      // gli orari sono locali e senza fuso: la differenza è solo un ripiego se manca la durata
      durationMin: isoDurationMin(g.duration) ?? minutesBetween(g.departing_at, g.arriving_at),
    }));
    const first = segments[0], last = segments[segments.length - 1];
    if (!first || !last) throw new ProviderError("offerta del fornitore senza voli");
    return {
      from: s.origin.iata_code,
      to: s.destination.iata_code,
      departAt: first.departAt,
      arriveAt: last.arriveAt,
      durationMin: isoDurationMin(s.duration) ?? segments.reduce((n, g) => n + g.durationMin, 0),
      stops: segments.length - 1,
      segments,
    };
  });
  // bagaglio del primo passeggero sul primo volo (Duffel lo dà per segmento e passeggero)
  const bags = o.slices[0]?.segments[0]?.passengers?.[0]?.baggages;
  const qty = (t: "checked" | "carry_on") => (bags ? bags.filter((b) => b.type === t).reduce((n, b) => n + b.quantity, 0) : null);
  return {
    providerOfferId: o.id,
    totalCents: toCents(o.total_amount),
    currency: o.total_currency,
    carrierCode: o.owner.iata_code ?? "",
    carrierName: o.owner.name,
    slices,
    baggage: { carryOn: qty("carry_on"), checked: qty("checked") },
    refundable: o.conditions?.refund_before_departure ? o.conditions.refund_before_departure.allowed : null,
  };
}

export function duffelRequestBody(req: SearchRequest, childAge = 10) {
  const slices = [{ origin: req.origin, destination: req.destination, departure_date: req.departDate }];
  if (req.returnDate) slices.push({ origin: req.destination, destination: req.origin, departure_date: req.returnDate });
  return {
    data: {
      slices,
      passengers: [...Array.from({ length: req.adults }, () => ({ type: "adult" })), ...Array.from({ length: req.children }, () => ({ age: childAge }))],
      cabin_class: req.cabin,
      ...(req.maxStops !== null ? { max_connections: req.maxStops } : {}),
    },
  };
}

export function createDuffelProvider(opts: DuffelOptions): FlightProvider {
  const base = opts.baseUrl ?? "https://api.duffel.com";
  const doFetch = opts.fetch ?? fetch;
  const test = opts.token.startsWith("duffel_test_");
  return {
    info: { id: "duffel", label: test ? "Duffel (ambiente di test)" : "Duffel", testData: test },
    async search(req, signal) {
      const timeout = AbortSignal.timeout(opts.timeoutMs ?? 30_000);
      let res: Response;
      try {
        res = await doFetch(`${base}/air/offer_requests?return_offers=true&supplier_timeout=20000`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${opts.token}`,
            "Duffel-Version": "v2",
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(duffelRequestBody(req, opts.childAge)),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch (e) {
        if (signal?.aborted) throw new ProviderError("Ricerca annullata.", 499);
        const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
        throw new ProviderError(timedOut ? "Il fornitore voli non ha risposto in tempo: riprova." : "Fornitore voli non raggiungibile.", 504);
      }
      const body = (await res.json().catch(() => null)) as { data?: { offers?: DOffer[] }; errors?: { message?: string }[] } | null;
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) throw new ProviderError("Chiave del fornitore voli non valida: avvisa chi gestisce il configuratore.", 502);
        if (res.status === 429) throw new ProviderError("Troppe ricerche in poco tempo verso il fornitore: riprova tra un minuto.", 503);
        // il messaggio Duffel spiega errori di richiesta (es. data passata); mai il token
        const msg = body?.errors?.[0]?.message;
        throw new ProviderError(res.status < 500 && msg ? `Il fornitore ha rifiutato la ricerca: ${msg}` : `Errore del fornitore voli (${res.status}).`, res.status < 500 ? 400 : 502);
      }
      return (body?.data?.offers ?? []).map(mapDuffelOffer);
    },
  };
}

import { describe, expect, it } from "vitest";
import { createSerpApiProvider, isoLocal, mapOffer, type GItinerary, type GResponse } from "../src/flights/providers/serpapi.js";
import { ProviderError, SearchRequest } from "../src/flights/types.js";

/** Itinerario nel formato della documentazione SerpApi Google Flights (solo i campi usati). */
const leg = (from: string, to: string, dep: string, arr: string, airline: string, no: string, minutes: number) => ({
  departure_airport: { id: from, name: from, time: dep },
  arrival_airport: { id: to, name: to, time: arr },
  duration: minutes,
  airline,
  flight_number: no,
  travel_class: "Economy",
});
const DIRECT: GItinerary = {
  flights: [leg("FCO", "LHR", "2027-01-15 07:10", "2027-01-15 09:00", "ITA", "AZ 204", 170)],
  total_duration: 170,
  price: 189,
  departure_token: "dep-1",
  booking_token: "book-1",
};
const VIA_FRA: GItinerary = {
  flights: [
    leg("FCO", "FRA", "2027-01-15 06:00", "2027-01-15 08:05", "Lufthansa", "LH 231", 125),
    leg("FRA", "LHR", "2027-01-15 09:30", "2027-01-15 10:15", "Lufthansa", "LH 900", 105),
  ],
  total_duration: 315,
  price: 142,
  departure_token: "dep-2",
};
const BACK: GItinerary = {
  flights: [leg("LHR", "FCO", "2027-01-20 18:00", "2027-01-20 21:25", "British Airways", "BA 560", 145)],
  total_duration: 145,
  price: 311.5,
  booking_token: "book-back",
};

const req = (o: Partial<SearchRequest> = {}) => SearchRequest.parse({ origin: "FCO", destination: "LHR", departDate: "2027-01-15", ...o });

/** fetch finta: registra le query e risponde in base al departure_token. */
function fakeFetch(answer: (q: URLSearchParams) => { status?: number; body: GResponse }) {
  const calls: URLSearchParams[] = [];
  const f = (async (url: string) => {
    const q = new URL(url).searchParams;
    calls.push(q);
    const a = answer(q);
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("SerpApi (Google Flights)", () => {
  it("converte orari e numeri di volo", () => {
    expect(isoLocal("2027-01-15 07:10")).toBe("2027-01-15T07:10:00");
    const o = mapOffer([VIA_FRA], 142, "EUR");
    expect(o).toMatchObject({ totalCents: 14200, currency: "EUR", carrierCode: "LH", carrierName: "Lufthansa", baggage: { carryOn: null, checked: null }, refundable: null });
    expect(o.slices[0]).toMatchObject({ from: "FCO", to: "LHR", stops: 1, durationMin: 315, departAt: "2027-01-15T06:00:00", arriveAt: "2027-01-15T10:15:00" });
    expect(o.slices[0]!.segments.map((s) => s.flightNumber)).toEqual(["LH231", "LH900"]);
    expect(o.providerOfferId).toMatch(/^serp_[0-9a-f]{24}$/);
  });

  it("solo andata: una chiamata con i parametri di Google Flights", async () => {
    const { f, calls } = fakeFetch(() => ({ body: { best_flights: [DIRECT], other_flights: [VIA_FRA] } }));
    const p = createSerpApiProvider({ apiKey: "chiave-segreta", fetch: f });
    const offers = await p.search(req({ adults: 2, children: 1, cabin: "business", maxStops: 1 }));
    expect(offers.map((o) => o.totalCents)).toEqual([18900, 14200]);
    expect(calls).toHaveLength(1);
    const q = Object.fromEntries(calls[0]!);
    expect(q).toMatchObject({
      engine: "google_flights", type: "2", departure_id: "FCO", arrival_id: "LHR", outbound_date: "2027-01-15",
      adults: "2", children: "1", travel_class: "3", stops: "2", currency: "EUR", hl: "it", api_key: "chiave-segreta",
    });
    expect(q.return_date).toBeUndefined();
  });

  it("andata e ritorno: ritorni delle andate migliori, offerte complete col prezzo totale", async () => {
    const { f, calls } = fakeFetch((q) =>
      q.get("departure_token") ? { body: { best_flights: [BACK] } } : { body: { best_flights: [DIRECT], other_flights: [VIA_FRA] } },
    );
    const p = createSerpApiProvider({ apiKey: "k", returnOptions: 2, fetch: f });
    const offers = await p.search(req({ returnDate: "2027-01-20" }));
    expect(calls.map((c) => c.get("departure_token"))).toEqual([null, "dep-1", "dep-2"]);
    expect(calls[0]!.get("type")).toBe("1");
    expect(calls[0]!.get("return_date")).toBe("2027-01-20");
    expect(offers).toHaveLength(2);
    expect(offers[0]!.slices.map((s) => `${s.from}-${s.to}`)).toEqual(["FCO-LHR", "LHR-FCO"]);
    expect(offers[0]!.totalCents).toBe(31150);
    expect(offers[0]!.carrierName).toBe("ITA + British Airways");
    expect(new Set(offers.map((o) => o.providerOfferId)).size).toBe(2);
  });

  it("nessun risultato: lista vuota, non errore", async () => {
    const { f } = fakeFetch(() => ({ body: { error: "Google Flights hasn't returned any results for this query." } }));
    expect(await createSerpApiProvider({ apiKey: "k", fetch: f }).search(req())).toEqual([]);
  });

  it("errori leggibili e chiave mai nei messaggi", async () => {
    const run = async (status: number, error: string) => {
      const { f } = fakeFetch(() => ({ status, body: { error } }));
      return createSerpApiProvider({ apiKey: "CHIAVE-SEGRETA-123", fetch: f }).search(req()).catch((e) => e);
    };
    const bad = await run(401, "Invalid API key. Your API key should be here: https://serpapi.com/manage-api-key");
    expect(bad).toBeInstanceOf(ProviderError);
    expect(bad.message).toMatch(/SERPAPI_KEY/);
    expect((await run(429, "Your account has run out of searches.")).message).toMatch(/esaurite/);
    const param = await run(400, "Unsupported `XXX` departure_id parameter.");
    expect(param.status).toBe(400);
    for (const e of [bad, param]) expect(e.message).not.toContain("CHIAVE-SEGRETA-123");
  });

  it("rete giù: errore leggibile", async () => {
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    await expect(createSerpApiProvider({ apiKey: "k", fetch: down }).search(req())).rejects.toThrow(/non raggiungibile/);
  });
});

import { describe, expect, it } from "vitest";
import { createDuffelProvider, duffelRequestBody, isoDurationMin, mapDuffelOffer, toCents, type DOffer } from "../src/flights/providers/duffel.js";
import { ProviderError, SearchRequest } from "../src/flights/types.js";

/** Offerta nel formato della documentazione Duffel v2 (solo i campi usati). */
const SAMPLE: DOffer = {
  id: "off_0000AJyeTHaH0vR9Zx2Djv",
  total_amount: "245.6",
  total_currency: "EUR",
  owner: { iata_code: "ZZ", name: "Duffel Airways" },
  conditions: { refund_before_departure: { allowed: false } },
  slices: [
    {
      origin: { iata_code: "FCO" },
      destination: { iata_code: "LHR" },
      duration: "PT4H50M",
      segments: [
        {
          origin: { iata_code: "FCO" },
          destination: { iata_code: "FRA" },
          departing_at: "2027-01-15T07:10:00",
          arriving_at: "2027-01-15T09:00:00",
          duration: "PT1H50M",
          marketing_carrier: { iata_code: "ZZ", name: "Duffel Airways" },
          marketing_carrier_flight_number: "1234",
          passengers: [{ baggages: [{ type: "checked", quantity: 1 }, { type: "carry_on", quantity: 1 }] }],
        },
        {
          origin: { iata_code: "FRA" },
          destination: { iata_code: "LHR" },
          departing_at: "2027-01-15T10:15:00",
          arriving_at: "2027-01-15T11:00:00",
          duration: "PT1H45M",
          marketing_carrier: { iata_code: "ZZ", name: "Duffel Airways" },
          marketing_carrier_flight_number: "88",
        },
      ],
    },
  ],
};

const req = SearchRequest.parse({ origin: "FCO", destination: "LHR", departDate: "2027-01-15", returnDate: "2027-01-20", adults: 2, children: 1, maxStops: 1 });

describe("Duffel", () => {
  it("legge durate ISO e importi senza errori di arrotondamento", () => {
    expect(isoDurationMin("PT4H50M")).toBe(290);
    expect(isoDurationMin("P1DT2H")).toBe(1560);
    expect(isoDurationMin("PT45M")).toBe(45);
    expect(isoDurationMin("boh")).toBeNull();
    expect(toCents("245.6")).toBe(24560);
    expect(toCents("0.29")).toBe(29);
    expect(toCents("1200")).toBe(120000);
  });

  it("converte un'offerta nel formato comune", () => {
    const o = mapDuffelOffer(SAMPLE);
    expect(o).toMatchObject({ providerOfferId: SAMPLE.id, totalCents: 24560, currency: "EUR", carrierName: "Duffel Airways", refundable: false, baggage: { carryOn: 1, checked: 1 } });
    expect(o.slices[0]).toMatchObject({ from: "FCO", to: "LHR", stops: 1, durationMin: 290, departAt: "2027-01-15T07:10:00", arriveAt: "2027-01-15T11:00:00" });
    expect(o.slices[0]!.segments.map((s) => s.flightNumber)).toEqual(["ZZ1234", "ZZ88"]);
  });

  it("costruisce la richiesta: andata e ritorno, passeggeri, classe, scali", () => {
    const body = duffelRequestBody(req);
    expect(body.data.slices).toEqual([
      { origin: "FCO", destination: "LHR", departure_date: "2027-01-15" },
      { origin: "LHR", destination: "FCO", departure_date: "2027-01-20" },
    ]);
    expect(body.data.passengers).toEqual([{ type: "adult" }, { type: "adult" }, { age: 10 }]);
    expect(body.data).toMatchObject({ cabin_class: "economy", max_connections: 1 });
    expect("max_connections" in duffelRequestBody({ ...req, maxStops: null }).data).toBe(false);
  });

  it("chiama l'API con versione e token, e mappa le offerte", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ data: { offers: [SAMPLE] } }), { status: 201, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const p = createDuffelProvider({ token: "duffel_test_abc", fetch: fake });
    expect(p.info.testData).toBe(true);
    const offers = await p.search(req);
    expect(offers).toHaveLength(1);
    expect(seen!.url).toBe("https://api.duffel.com/air/offer_requests?return_offers=true&supplier_timeout=20000");
    const h = seen!.init.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer duffel_test_abc");
    expect(h["Duffel-Version"]).toBe("v2");
  });

  it("errori: chiave non valida e rifiuto della richiesta, senza mai mostrare il token", async () => {
    const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    const auth = createDuffelProvider({ token: "duffel_live_SEGRETO", fetch: reply(401, { errors: [{ message: "invalid token duffel_live_SEGRETO" }] }) });
    const e1 = await auth.search(req).catch((e) => e);
    expect(e1).toBeInstanceOf(ProviderError);
    expect(e1.message).not.toContain("SEGRETO");
    const bad = createDuffelProvider({ token: "t", fetch: reply(422, { errors: [{ message: "departure_date must be in the future" }] }) });
    const e2 = await bad.search(req).catch((e) => e);
    expect(e2.status).toBe(400);
    expect(e2.message).toContain("must be in the future");
  });

  it("rete giù o timeout: errore leggibile", async () => {
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    await expect(createDuffelProvider({ token: "t", fetch: down }).search(req)).rejects.toThrow(/non raggiungibile/);
  });
});

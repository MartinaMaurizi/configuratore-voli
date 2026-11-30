import { describe, expect, it } from "vitest";
import { createMockProvider } from "../src/flights/providers/mock.js";
import { ProviderError, SearchRequest } from "../src/flights/types.js";

const today = () => new Date("2026-11-30T00:00:00Z");
const p = createMockProvider({ today });
const req = (o: Partial<SearchRequest> = {}) => SearchRequest.parse({ origin: "FCO", destination: "LHR", departDate: "2027-01-15", ...o });

describe("fornitore dati di prova", () => {
  it("è deterministico: stessa ricerca, stessi voli", async () => {
    expect(await p.search(req())).toEqual(await p.search(req()));
  });

  it("dà offerte coerenti: tratte concatenate, durate e prezzi positivi", async () => {
    const offers = await p.search(req());
    expect(offers.length).toBeGreaterThanOrEqual(8);
    for (const o of offers) {
      expect(o.totalCents).toBeGreaterThan(0);
      const s = o.slices[0]!;
      expect(s.from).toBe("FCO");
      expect(s.to).toBe("LHR");
      expect(s.stops).toBe(s.segments.length - 1);
      expect(s.durationMin).toBeGreaterThanOrEqual(s.segments.reduce((n, g) => n + g.durationMin, 0));
      s.segments.forEach((g, i) => {
        if (i > 0) expect(g.from).toBe(s.segments[i - 1]!.to);
      });
    }
  });

  it("Roma–Londra diretto dura circa due ore e mezza", async () => {
    const direct = (await p.search(req({ maxStops: 0 }))).map((o) => o.slices[0]!);
    expect(direct.every((s) => s.stops === 0)).toBe(true);
    for (const s of direct) expect(s.durationMin).toBeGreaterThan(120), expect(s.durationMin).toBeLessThan(200);
  });

  it("rispetta il massimo di scali e l'andata e ritorno", async () => {
    const offers = await p.search(req({ destination: "SYD", maxStops: 1, returnDate: "2027-02-01" }));
    expect(offers.length).toBeGreaterThan(0);
    for (const o of offers) {
      expect(o.slices).toHaveLength(2);
      expect(o.slices[1]!.from).toBe("SYD");
      expect(o.slices.every((s) => s.stops <= 1)).toBe(true);
    }
  });

  it("business costa più di economy, e così più passeggeri", async () => {
    const min = async (r: SearchRequest) => Math.min(...(await p.search(r)).map((o) => o.totalCents));
    // semi diversi per classe: il confronto è sul minimo, con margine ampio
    expect(await min(req({ cabin: "business" }))).toBeGreaterThan((await min(req())) * 1.8);
    const one = await p.search(req());
    const three = await p.search(req({ adults: 3 }));
    expect(three[0]!.totalCents).toBeGreaterThan(one[0]!.totalCents * 2.9);
  });

  it("aeroporto fuori elenco: errore chiaro", async () => {
    await expect(p.search(req({ destination: "XXX" }))).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("validazione della richiesta", () => {
  it("rifiuta tratta nulla, ritorno prima dell'andata, troppi passeggeri e date inesistenti", () => {
    expect(SearchRequest.safeParse({ origin: "FCO", destination: "fco", departDate: "2027-01-15" }).success).toBe(false);
    expect(SearchRequest.safeParse({ origin: "FCO", destination: "LHR", departDate: "2027-01-15", returnDate: "2027-01-10" }).success).toBe(false);
    expect(SearchRequest.safeParse({ origin: "FCO", destination: "LHR", departDate: "2027-01-15", adults: 5, children: 5 }).success).toBe(false);
    expect(SearchRequest.safeParse({ origin: "FCO", destination: "LHR", departDate: "2027-02-30" }).success).toBe(false);
  });
  it("normalizza codici e valori predefiniti", () => {
    expect(SearchRequest.parse({ origin: " fco", destination: "lhr", departDate: "2027-01-15" })).toEqual({
      origin: "FCO", destination: "LHR", departDate: "2027-01-15", returnDate: null, adults: 1, children: 0, cabin: "economy", maxStops: null,
    });
  });
});

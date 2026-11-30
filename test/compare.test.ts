import { describe, expect, it } from "vitest";
import { rankOffers } from "../src/flights/compare.js";
import type { FlightOffer } from "../src/flights/types.js";

const offer = (id: string, eur: number, minutes: number, stops: number, currency = "EUR"): FlightOffer => ({
  providerOfferId: id,
  totalCents: eur * 100,
  currency,
  carrierCode: "X1",
  carrierName: "Aurora Air",
  baggage: { carryOn: 1, checked: 0 },
  refundable: false,
  slices: [{ from: "FCO", to: "LHR", departAt: "2027-01-15T08:00:00", arriveAt: "2027-01-15T10:00:00", durationMin: minutes, stops, segments: [] }],
});

describe("confronto delle offerte", () => {
  it("etichetta la più economica, la più veloce e la migliore", () => {
    const r = rankOffers([offer("cheap-slow", 100, 600, 2), offer("fast-dear", 400, 150, 0), offer("balanced", 150, 200, 0)]);
    expect(r[0]!.providerOfferId).toBe("balanced");
    expect(r.find((o) => o.providerOfferId === "cheap-slow")!.badges).toEqual(["cheapest"]);
    expect(r.find((o) => o.providerOfferId === "fast-dear")!.badges).toEqual(["fastest"]);
    expect(r[0]!.badges).toEqual(["best"]);
  });

  it("un'offerta che vince su tutto prende tutte e tre le etichette, punteggio 0", () => {
    const r = rankOffers([offer("a", 100, 150, 0), offer("b", 200, 300, 1)]);
    expect(r[0]!.badges).toEqual(["best", "cheapest", "fastest"]);
    expect(r[0]!.score).toBe(0);
    expect(r[1]!.score).toBeCloseTo(1);
  });

  it("offerte identiche: punteggio 0, nessuna divisione per zero", () => {
    const r = rankOffers([offer("a", 100, 150, 0), offer("b", 100, 150, 0)]);
    expect(r.map((o) => o.score)).toEqual([0, 0]);
  });

  it("valute miste: tiene la prevalente", () => {
    const r = rankOffers([offer("a", 100, 150, 0), offer("b", 120, 150, 0), offer("c", 50, 150, 0, "USD")]);
    expect(r.map((o) => o.providerOfferId)).toEqual(["a", "b"]);
  });

  it("nessuna offerta: lista vuota", () => {
    expect(rankOffers([])).toEqual([]);
  });
});

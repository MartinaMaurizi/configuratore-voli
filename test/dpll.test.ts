import { describe, expect, it } from "vitest";
import { filterOptions } from "../src/flights/filters.js";
import { Cnf, satisfiable, solve, type Clause } from "../src/flights/sat/dpll.js";
import type { FlightOffer } from "../src/flights/types.js";

/** Generatore pseudo-casuale con seme: i test sono ripetibili. */
function rng(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

/** Ricerca esaustiva: prova tutte le 2^n assegnazioni (riferimento per verificare DPLL). */
function bruteForce(clauses: Clause[], n: number): boolean {
  for (let mask = 0; mask < 1 << n; mask++) {
    const val = (l: number) => (((mask >> (Math.abs(l) - 1)) & 1) === 1) === l > 0;
    if (clauses.every((c) => c.some(val))) return true;
  }
  return false;
}

const satisfies = (clauses: Clause[], a: ReadonlyMap<number, boolean>) => clauses.every((c) => c.some((l) => a.get(Math.abs(l)) === l > 0));

describe("DPLL", () => {
  it("formule note", () => {
    expect(satisfiable([[1, 2], [-1, 2], [1, -2]])).toBe(true); // x1 = x2 = vero
    expect(satisfiable([[1, 2], [-1, 2], [1, -2], [-1, -2]])).toBe(false); // tutte e quattro le combinazioni escluse
    expect(satisfiable([[1], [-1]])).toBe(false);
    expect(satisfiable([[]])).toBe(false); // clausola vuota
    expect(satisfiable([])).toBe(true); // formula vuota
    expect(satisfiable([[1, 2]], [-1, -2])).toBe(false); // le ipotesi contano
  });

  it("la soluzione restituita rende vera ogni clausola", () => {
    const f: Clause[] = [[1, -3], [2, 3, -1], [-2, 4], [-4, -1, 3]];
    const a = solve(f)!;
    expect(a).not.toBeNull();
    expect(satisfies(f, a)).toBe(true);
  });

  it("coincide con la ricerca esaustiva su 500 formule casuali (3-SAT, vicino alla soglia di difficoltà)", () => {
    const rand = rng(42);
    let sat = 0;
    for (let k = 0; k < 500; k++) {
      const n = 3 + Math.floor(rand() * 8); // 3..10 variabili
      const m = Math.round(n * 4.26); // rapporto clausole/variabili dove metà delle formule è soddisfacibile
      const clauses: Clause[] = Array.from({ length: m }, () =>
        Array.from({ length: 3 }, () => (1 + Math.floor(rand() * n)) * (rand() < 0.5 ? -1 : 1)),
      );
      const a = solve(clauses);
      expect(a !== null, `formula ${k}`).toBe(bruteForce(clauses, n));
      if (a) {
        expect(satisfies(clauses, a)).toBe(true);
        sat++;
      }
    }
    // la prova copre davvero entrambi i casi
    expect(sat).toBeGreaterThan(50);
    expect(sat).toBeLessThan(450);
  });

  it("Cnf: nomi leggibili e implicazioni", () => {
    const f = new Cnf();
    f.implies(f.v("pioggia"), f.v("ombrello")).add(f.v("pioggia"));
    const a = solve(f.clauses)!;
    expect(f.value(a, "ombrello")).toBe(true);
    expect(solve(f.clauses, [-f.v("ombrello")])).toBeNull();
  });
});

// ── filtri dei risultati ──
function offer(id: string, carrierName: string, bag: number | null, refundable: boolean | null): FlightOffer {
  return {
    providerOfferId: id,
    totalCents: 10000,
    currency: "EUR",
    carrierCode: carrierName.slice(0, 2).toUpperCase(),
    carrierName,
    slices: [],
    baggage: { carryOn: 1, checked: bag },
    refundable,
  };
}

/** Le stesse domande risposte guardando i voli uno per uno (riferimento). */
function direct(offers: FlightOffer[], s: { carriers: string[] | null; bag: boolean; refund: boolean }) {
  const ok = (o: FlightOffer, x: { carriers: string[] | null; bag: boolean; refund: boolean }) =>
    (x.carriers === null || x.carriers.includes(o.carrierName)) && (!x.bag || (o.baggage.checked ?? 0) > 0) && (!x.refund || o.refundable === true);
  const names = [...new Set(offers.map((o) => o.carrierName))].sort((a, b) => a.localeCompare(b, "it"));
  return {
    matching: offers.filter((o) => ok(o, s)).length,
    bag: offers.some((o) => ok(o, { ...s, bag: true })),
    refund: offers.some((o) => ok(o, { ...s, refund: true })),
    carriers: names.map((name) => ({ name, available: offers.some((o) => ok(o, { ...s, carriers: [name] })) })),
  };
}

describe("filtri con DPLL", () => {
  const offers = [
    offer("a", "Alfa Air", 1, false),
    offer("b", "Alfa Air", 0, true),
    offer("c", "Beta Jet", 0, false),
    offer("d", "Gamma", null, null),
  ];

  it("spegne le opzioni che porterebbero a zero voli", () => {
    // col bagaglio resta solo Alfa Air (volo a), che non è rimborsabile
    const r = filterOptions(offers, { carriers: null, bag: true, refund: false });
    expect(r.matching).toBe(1);
    expect(r.witness).toBe("a");
    expect(r.refund.available).toBe(false);
    expect(r.carriers).toEqual([
      { name: "Alfa Air", available: true },
      { name: "Beta Jet", available: false },
      { name: "Gamma", available: false },
    ]);
    // il filtro acceso non spegne sé stesso: si può sempre togliere
    expect(r.bag.available).toBe(true);
  });

  it("le compagnie scelte limitano gli altri filtri", () => {
    const r = filterOptions(offers, { carriers: ["Beta Jet", "Gamma"], bag: false, refund: false });
    expect(r.matching).toBe(2);
    expect(r.bag.available).toBe(false);
    expect(r.refund.available).toBe(false);
    // ma non le altre compagnie (stesso gruppo): Alfa Air resta selezionabile
    expect(r.carriers.find((c) => c.name === "Alfa Air")!.available).toBe(true);
  });

  it("dato assente dal fornitore: opzione spenta e segnata come sconosciuta", () => {
    const r = filterOptions([offer("x", "Gamma", null, null)], { carriers: null, bag: false, refund: false });
    expect(r.bag).toEqual({ available: false, known: false });
    expect(r.refund).toEqual({ available: false, known: false });
  });

  it("nessun volo: tutto spento", () => {
    const r = filterOptions([], { carriers: null, bag: false, refund: false });
    expect(r).toMatchObject({ matching: 0, witness: null, bag: { available: false }, refund: { available: false }, carriers: [] });
  });

  it("coincide con il controllo diretto su 300 ricerche casuali", () => {
    const rand = rng(7);
    const names = ["Alfa Air", "Beta Jet", "Gamma", "Delta Wings", "Epsilon"];
    for (let k = 0; k < 300; k++) {
      const list = Array.from({ length: Math.floor(rand() * 25) }, (_, i) =>
        offer(`o${i}`, names[Math.floor(rand() * names.length)]!, rand() < 0.2 ? null : Math.floor(rand() * 3), rand() < 0.2 ? null : rand() < 0.4),
      );
      const state = {
        carriers: rand() < 0.4 ? null : names.filter(() => rand() < 0.5),
        bag: rand() < 0.5,
        refund: rand() < 0.5,
      };
      const r = filterOptions(list, state);
      const d = direct(list, state);
      expect({ matching: r.matching, bag: r.bag.available, refund: r.refund.available, carriers: r.carriers }, `ricerca ${k}`).toEqual(d);
      if (r.witness) {
        const w = list.find((o) => o.providerOfferId === r.witness)!;
        expect(direct([w], state).matching).toBe(1); // la soluzione del solver rispetta davvero i filtri
      } else expect(r.matching).toBe(0);
    }
  });
});

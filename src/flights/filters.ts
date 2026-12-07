/**
 * Filtri dei risultati come problema di soddisfacibilità (SAT), risolto con DPLL (sat/dpll.ts).
 *
 * È la tecnica dei configuratori di prodotto: dopo ogni scelta dell'utente si chiede al solver quali opzioni
 * degli altri filtri portano ancora ad almeno un volo, e le altre si spengono prima che l'utente le scelga.
 *
 * Variabili:
 *   volo:<i>          il volo i è quello scelto
 *   bagaglio          il volo scelto ha almeno un bagaglio in stiva
 *   rimborsabile      il volo scelto ha una tariffa rimborsabile
 *   compagnia:<nome>  il volo scelto è di questa compagnia
 *
 * Clausole (la formula F della ricerca):
 *   - almeno un volo:                       volo:1 ∨ volo:2 ∨ … ∨ volo:n
 *   - ogni volo fissa le sue caratteristiche: volo:i → bagaglio (o → ¬bagaglio), lo stesso per rimborsabile,
 *                                            volo:i → compagnia:<sua>, volo:i → ¬compagnia:<altre>
 * Non serve "al massimo un volo": due voli scelti insieme dovrebbero avere le stesse caratteristiche, quindi ogni
 * soluzione contiene comunque un volo che rispetta tutti i filtri.
 *
 * Filtri dell'utente = ipotesi: bagaglio, rimborsabile, (compagnia:A ∨ compagnia:B …) per le compagnie mostrate.
 * Un'opzione x di un filtro è disponibile se SAT(F ∧ filtri degli ALTRI gruppi ∧ x): il proprio gruppo non conta,
 * altrimenti un filtro già acceso spegnerebbe le alternative al suo interno.
 */
import { Cnf, solve, type Literal, type SolveStats } from "./sat/dpll.js";
import type { FlightOffer } from "./types.js";

export interface FilterState {
  /** compagnie mostrate; null = tutte */
  carriers: string[] | null;
  bag: boolean;
  refund: boolean;
}

export interface FilterOptions {
  /** voli che rispettano i filtri (uno è la soluzione trovata dal solver) */
  matching: number;
  /** id di un volo che rispetta i filtri, se c'è: la "prova" del solver */
  witness: string | null;
  bag: { available: boolean; known: boolean };
  refund: { available: boolean; known: boolean };
  carriers: { name: string; available: boolean }[];
  stats: SolveStats & { variables: number; clauses: number };
}

const hasBag = (o: FlightOffer) => (o.baggage.checked ?? 0) > 0;
const isRefundable = (o: FlightOffer) => o.refundable === true;

export function buildFormula(offers: readonly FlightOffer[]) {
  const f = new Cnf();
  const carriers = [...new Set(offers.map((o) => o.carrierName))].sort((a, b) => a.localeCompare(b, "it"));
  const bag = f.v("bagaglio");
  const refund = f.v("rimborsabile");
  const carrier = (name: string) => f.v(`compagnia:${name}`);
  carriers.forEach(carrier);

  f.add(...offers.map((_, i) => f.v(`volo:${i}`))); // almeno un volo (con zero voli: clausola vuota, insoddisfacibile)
  offers.forEach((o, i) => {
    const pick = f.v(`volo:${i}`);
    f.implies(pick, hasBag(o) ? bag : -bag);
    f.implies(pick, isRefundable(o) ? refund : -refund);
    for (const name of carriers) f.implies(pick, name === o.carrierName ? carrier(name) : -carrier(name));
  });
  return { f, carriers, bag, refund, carrier };
}

/** Disponibilità di ogni opzione dei filtri, dato lo stato attuale. */
export function filterOptions(offers: readonly FlightOffer[], state: FilterState): FilterOptions {
  const { f, carriers, bag, refund, carrier } = buildFormula(offers);
  const stats: SolveStats = { decisions: 0, conflicts: 0 };
  const shown = state.carriers === null ? carriers : carriers.filter((c) => state.carriers!.includes(c));

  // il filtro sulle compagnie è una clausola (OR), non un'ipotesi singola: si aggiunge come clausola in più
  const withCarriers = (extra: Literal[][]) => (state.carriers === null ? extra : [...extra, shown.map(carrier)]);
  const sat = (assumptions: Literal[], extraClauses: Literal[][] = []) => solve([...f.clauses, ...extraClauses], assumptions, stats);

  const flags = (skip?: "bag" | "refund") => [...(state.bag && skip !== "bag" ? [bag] : []), ...(state.refund && skip !== "refund" ? [refund] : [])];

  const all = sat(flags(), withCarriers([]));
  const witnessIndex = all ? offers.findIndex((_, i) => f.value(all, `volo:${i}`) === true) : -1;

  return {
    matching: offers.filter(
      (o) => shown.includes(o.carrierName) && (!state.bag || hasBag(o)) && (!state.refund || isRefundable(o)),
    ).length,
    witness: witnessIndex >= 0 ? offers[witnessIndex]!.providerOfferId : null,
    bag: { available: !!sat([...flags("bag"), bag], withCarriers([])), known: offers.some((o) => o.baggage.checked != null) },
    refund: { available: !!sat([...flags("refund"), refund], withCarriers([])), known: offers.some((o) => o.refundable != null) },
    carriers: carriers.map((name) => ({ name, available: !!sat([...flags(), carrier(name)]) })),
    stats: { ...stats, variables: 2 + carriers.length + offers.length, clauses: f.clauses.length },
  };
}

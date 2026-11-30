import { z } from "zod";

/** Classi di viaggio accettate da tutti i fornitori (nomi Duffel/IATA). */
export const CABINS = ["economy", "premium_economy", "business", "first"] as const;
export type Cabin = (typeof CABINS)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "data nel formato AAAA-MM-GG").refine(
  (s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s),
  "data inesistente",
);
const iata = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "codice aeroporto IATA di 3 lettere");

/** Richiesta di ricerca, validata sul server (la pagina non è una fonte affidabile). */
export const SearchRequest = z
  .object({
    origin: iata,
    destination: iata,
    departDate: isoDate,
    returnDate: isoDate.nullish().transform((v) => v ?? null),
    adults: z.number().int().min(1).max(9).default(1),
    children: z.number().int().min(0).max(8).default(0),
    cabin: z.enum(CABINS).default("economy"),
    /** null = qualsiasi numero di scali */
    maxStops: z.number().int().min(0).max(2).nullish().transform((v) => v ?? null),
  })
  .superRefine((r, ctx) => {
    if (r.origin === r.destination) ctx.addIssue({ code: "custom", path: ["destination"], message: "partenza e arrivo coincidono" });
    if (r.returnDate && r.returnDate < r.departDate)
      ctx.addIssue({ code: "custom", path: ["returnDate"], message: "il ritorno è prima dell'andata" });
    if (r.adults + r.children > 9) ctx.addIssue({ code: "custom", path: ["children"], message: "al massimo 9 passeggeri" });
  });
export type SearchRequest = z.output<typeof SearchRequest>;

export interface Segment {
  from: string;
  to: string;
  /** ora locale dell'aeroporto, ISO senza fuso (come la danno i fornitori) */
  departAt: string;
  arriveAt: string;
  carrierCode: string;
  carrierName: string;
  flightNumber: string;
  durationMin: number;
}

export interface Slice {
  from: string;
  to: string;
  departAt: string;
  arriveAt: string;
  durationMin: number;
  stops: number;
  segments: Segment[];
}

/** Offerta normalizzata: uguale per ogni fornitore, è ciò che salviamo e confrontiamo. */
export interface FlightOffer {
  providerOfferId: string;
  /** prezzo totale per tutti i passeggeri, in centesimi */
  totalCents: number;
  currency: string;
  carrierCode: string;
  carrierName: string;
  slices: Slice[];
  baggage: { carryOn: number | null; checked: number | null };
  refundable: boolean | null;
}

export interface ProviderInfo {
  id: string;
  label: string;
  /** true se i dati non sono reali (mostrato in pagina) */
  testData: boolean;
}

/**
 * Contratto di ogni fornitore di dati voli. L'app conosce solo questa interfaccia: cambiare fornitore
 * (dati di prova → Duffel → altro) significa scrivere un adattatore, non toccare servizio, DB o pagine.
 */
export interface FlightProvider {
  info: ProviderInfo;
  search(req: SearchRequest, signal?: AbortSignal): Promise<FlightOffer[]>;
}

/** Errore del fornitore mostrabile all'utente (senza dettagli tecnici o chiavi). */
export class ProviderError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

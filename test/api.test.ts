import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDb, type DbHandle } from "../src/db/client.js";
import { createMockProvider } from "../src/flights/providers/mock.js";
import { searches } from "../src/db/schema.js";
import { ProviderError, type FlightProvider } from "../src/flights/types.js";

let handle: DbHandle;
let app: FastifyInstance;
const mock = createMockProvider({ today: () => new Date("2026-11-30T00:00:00Z") });
let failNext = false;
const provider: FlightProvider = {
  info: mock.info,
  search: (r, s) => (failNext ? Promise.reject(new ProviderError("Fornitore giù", 503)) : mock.search(r, s)),
};

beforeAll(async () => {
  // Database PostgreSQL vero (PGlite in memoria) con le stesse migrazioni della produzione
  handle = await openDb({ pgliteDir: "memory://" });
  app = await buildApp({ config: loadConfig({ DEV_AUTH_BYPASS: "1", DEV_USER_NAME: "Anna Test" }), db: handle.db, provider });
});
afterAll(async () => {
  await app.close();
  await handle.close();
});

const search = (body: object) => app.inject({ method: "POST", url: "/api/searches", payload: body });

describe("API", () => {
  it("pagine e intestazioni di sicurezza", async () => {
    for (const url of ["/", "/storico", "/preferiti"]) {
      const r = await app.inject(url);
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain("Configuratore voli");
      expect(r.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(r.headers["content-security-policy"]).toContain("base-uri 'none'");
      expect(r.headers["content-security-policy"]).toContain("form-action 'self'");
      expect(r.headers["permissions-policy"]).toContain("camera=()");
      expect(r.headers["cross-origin-opener-policy"]).toBe("same-origin");
      expect(r.headers["cross-origin-embedder-policy"]).toBe("require-corp");
      expect(r.headers["cross-origin-resource-policy"]).toBe("same-origin");
    }
    expect((await app.inject("/static/ui/app.css")).statusCode).toBe(200);
  });

  it("suggerisce aeroporti per città, codice e senza accenti", async () => {
    const r = (q: string) => app.inject(`/api/airports?q=${encodeURIComponent(q)}`).then((x) => x.json().airports.map((a: { code: string }) => a.code));
    expect(await r("roma")).toEqual(expect.arrayContaining(["FCO", "CIA"]));
    expect((await r("lhr"))[0]).toBe("LHR");
    expect(await r("zurigo")).toEqual(["ZRH"]);
    expect(await r("")).toEqual([]);
  });

  it("cerca, salva e rilegge una ricerca uguale a quella restituita", async () => {
    const r = await search({ origin: "FCO", destination: "JFK", departDate: "2027-03-10", returnDate: "2027-03-17", adults: 2 });
    expect(r.statusCode).toBe(201);
    const res = r.json();
    expect(res.offers.length).toBeGreaterThan(0);
    expect(res.offers[0].badges).toContain("best");
    expect(res.provider.testData).toBe(true);
    const again = await app.inject(`/api/searches/${res.id}`);
    expect(again.statusCode).toBe(200);
    expect(again.json().offers).toEqual(res.offers);
    expect(again.json().request).toEqual(res.request);
    expect(res.by).toBe("Anna Test");
  });

  it("errori di validazione nel formato della modale", async () => {
    const r = await search({ origin: "FCO", destination: "FCO", departDate: "2027-13-01" });
    expect(r.statusCode).toBe(400);
    const paths = r.json().errors.map((e: { path: string }) => e.path);
    expect(paths).toEqual(expect.arrayContaining(["departDate"]));
  });

  it("errore del fornitore: messaggio leggibile e ricerca salvata nello storico", async () => {
    failNext = true;
    const r = await search({ origin: "MXP", destination: "CDG", departDate: "2027-04-01" });
    failNext = false;
    expect(r.statusCode).toBe(503);
    expect(r.json().detail).toBe("Fornitore giù");
    const saved = await app.inject(`/api/searches/${r.json().searchId}`);
    expect(saved.json()).toMatchObject({ error: "Fornitore giù", offers: [] });
  });

  it("storico filtrato per tratta e andamento del prezzo", async () => {
    await search({ origin: "BLQ", destination: "BCN", departDate: "2027-05-01" });
    await search({ origin: "BLQ", destination: "BCN", departDate: "2027-05-08" });
    const list = (await app.inject("/api/searches?origin=BLQ&destination=BCN")).json().searches;
    expect(list).toHaveLength(2);
    expect(list[0].minPriceCents).toBeGreaterThan(0);
    // nello storico il fornitore ha anche il nome leggibile, non solo l'identificativo tecnico
    expect(list[0]).toMatchObject({ provider: "mock", providerLabel: "Dati di prova" });
    const h = (await app.inject("/api/history?origin=BLQ&destination=BCN")).json().points;
    expect(h.map((p: { departDate: string }) => p.departDate)).toEqual(["2027-05-01", "2027-05-08"]);
    expect(typeof h[0].minPriceCents).toBe("number");
  });

  it("storico: una ricerca fatta con Google Flights mostra il nome leggibile del fornitore", async () => {
    const me = (await app.inject("/api/me")).json();
    await handle.db.insert(searches).values({
      userId: me.id, provider: "serpapi", testData: false, origin: "FCO", destination: "NRT", departDate: "2027-06-01",
      adults: 1, children: 0, cabin: "economy", offerCount: 0, durationMs: 10,
    });
    const list = (await app.inject("/api/searches?origin=FCO&destination=NRT")).json().searches;
    expect(list[0]).toMatchObject({ provider: "serpapi", providerLabel: "Google Flights (SerpApi)" });
  });

  it("ricerca inesistente o id non valido: 404", async () => {
    expect((await app.inject("/api/searches/00000000-0000-0000-0000-000000000000")).statusCode).toBe(404);
    expect((await app.inject("/api/searches/nope")).statusCode).toBe(404);
  });
  it("filtri: il solver dice quali opzioni portano ancora a dei voli", async () => {
    const res = (await search({ origin: "FCO", destination: "LHR", departDate: "2027-04-02" })).json();
    const filters = (body: object) => app.inject({ method: "POST", url: `/api/searches/${res.id}/filters`, payload: body });
    const all = await filters({});
    expect(all.statusCode).toBe(200);
    const r = all.json();
    expect(r.matching).toBe(res.offers.length);
    expect(r.carriers.length).toBe(new Set(res.offers.map((o: { carrierName: string }) => o.carrierName)).size);
    expect(r.stats.clauses).toBeGreaterThan(res.offers.length);
    // con una sola compagnia, gli altri filtri seguono i suoi voli
    const one = r.carriers[0].name;
    const mine = res.offers.filter((o: { carrierName: string }) => o.carrierName === one);
    const f = (await filters({ carriers: [one] })).json();
    expect(f.matching).toBe(mine.length);
    expect(f.bag.available).toBe(mine.some((o: { baggage: { checked: number | null } }) => (o.baggage.checked ?? 0) > 0));
    expect((await filters({ bag: "sì" })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/searches/00000000-0000-0000-0000-000000000000/filters", payload: {} })).statusCode).toBe(404);
  });
});

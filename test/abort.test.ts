import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDb, type DbHandle } from "../src/db/client.js";
import { createMockProvider } from "../src/flights/providers/mock.js";
import type { FlightProvider } from "../src/flights/types.js";

/**
 * Su un server HTTP vero (non app.inject): la ricerca non deve essere annullata mentre il fornitore lavora, e deve
 * esserlo se il browser si scollega. Regressione: l'evento "close" della richiesta annullava ogni ricerca reale.
 */
let handle: DbHandle;
let app: FastifyInstance;
let base = "";
const seen: { abortedDuring: boolean; abortedAfter: boolean }[] = [];
const mock = createMockProvider();
const slow: FlightProvider = {
  info: { id: "slow", label: "Lento", testData: true },
  async search(req, signal) {
    await new Promise((ok) => setTimeout(ok, 150));
    const abortedDuring = !!signal?.aborted;
    await new Promise((ok) => setTimeout(ok, 150));
    seen.push({ abortedDuring, abortedAfter: !!signal?.aborted });
    return mock.search(req);
  },
};

beforeAll(async () => {
  handle = await openDb({ pgliteDir: "memory://" });
  app = await buildApp({ config: loadConfig({ DEV_AUTH_BYPASS: "1" }), db: handle.db, provider: slow });
  base = await app.listen({ port: 0, host: "127.0.0.1" });
});
afterAll(async () => {
  await app.close();
  await handle.close();
});

const body = JSON.stringify({ origin: "FCO", destination: "LHR", departDate: "2027-02-01" });

describe("annullamento della ricerca", () => {
  it("una richiesta normale non viene annullata mentre il fornitore risponde", async () => {
    const r = await fetch(`${base}/api/searches`, { method: "POST", headers: { "content-type": "application/json" }, body });
    expect(r.status).toBe(201);
    expect(seen.at(-1)).toEqual({ abortedDuring: false, abortedAfter: false });
  });

  it("se il browser si scollega, il segnale arriva al fornitore", async () => {
    const ctl = new AbortController();
    const pending = fetch(`${base}/api/searches`, { method: "POST", headers: { "content-type": "application/json" }, body, signal: ctl.signal }).catch(() => null);
    await new Promise((ok) => setTimeout(ok, 50));
    ctl.abort();
    await pending;
    await new Promise((ok) => setTimeout(ok, 400));
    expect(seen.at(-1)!.abortedAfter).toBe(true);
  });
});

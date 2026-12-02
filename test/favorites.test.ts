import { eq } from "drizzle-orm";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { IdentityProvider, PendingLogin } from "../src/auth/entra.js";
import type { Claims } from "../src/auth/profile.js";
import { loadConfig } from "../src/config.js";
import { openDb, type DbHandle } from "../src/db/client.js";
import { favorites, searches } from "../src/db/schema.js";
import { createMockProvider } from "../src/flights/providers/mock.js";

/** Entra finto: il codice nella callback dice chi sta entrando. */
function fakeIdentity(people: Record<string, Claims>): IdentityProvider {
  return {
    async start(_callbackUrl, returnTo) {
      const pending: PendingLogin = { state: `st${Math.random().toString(36).slice(2)}`, nonce: "n", verifier: "v", ...(returnTo ? { returnTo } : {}) };
      return { redirectTo: new URL(`https://login.example/authorize?state=${pending.state}`), pending };
    },
    async finish(url, pending) {
      if (url.searchParams.get("state") !== pending.state) throw new Error("state diverso");
      const who = people[url.searchParams.get("code") ?? ""];
      if (!who) throw new Error("codice sconosciuto");
      return who;
    },
  };
}

let handle: DbHandle;
let app: FastifyInstance;
const identity = fakeIdentity({
  anna: { sub: "1", oid: "oid-anna", preferred_username: "anna@example.com", name: "Anna", groups: [] },
  luca: { sub: "2", oid: "oid-luca", preferred_username: "luca@example.com", name: "Luca", groups: [] },
  marta: { sub: "3", oid: "oid-marta", preferred_username: "marta@example.com", name: "Marta", groups: ["g-manager"] },
});

beforeAll(async () => {
  handle = await openDb({ pgliteDir: "memory://" });
  const config = loadConfig({
    APP_SECRET: "segreto-di-test-lungo-almeno-trentadue-caratteri",
    ENTRA_TENANT_ID: "t", ENTRA_CLIENT_ID: "c", ENTRA_CLIENT_SECRET: "s",
    ENTRA_MANAGER_GROUP: "g-manager",
    PUBLIC_URL: "https://voli.example.test",
  });
  app = await buildApp({ config, db: handle.db, provider: createMockProvider({ today: () => new Date("2026-11-30T00:00:00Z") }), identity });
});
afterAll(async () => {
  await app.close();
  await handle.close();
});

const cookieOf = (r: LightMyRequestResponse) => {
  const c = r.cookies.find((x) => x.name === "voli_session");
  return c ? `voli_session=${encodeURIComponent(c.value)}` : "";
};
async function login(code: string) {
  const start = await app.inject("/auth/entra");
  const state = new URL(start.headers.location as string).searchParams.get("state");
  return cookieOf(await app.inject({ url: `/auth/callback?code=${code}&state=${state}`, headers: { cookie: cookieOf(start) } }));
}
const search = (cookie: string, destination: string) =>
  app.inject({ method: "POST", url: "/api/searches", headers: { cookie }, payload: { origin: "FCO", destination, departDate: "2027-02-01" } }).then((r) => r.json());
const add = (cookie: string, searchId: string, offerId: string) =>
  app.inject({ method: "POST", url: "/api/favorites", headers: { cookie }, payload: { searchId, offerId } });
const list = async (cookie: string, qs = "") => (await app.inject({ url: `/api/favorites${qs}`, headers: { cookie } })).json().favorites;
const del = (cookie: string, id: string) => app.inject({ method: "DELETE", url: `/api/favorites/${id}`, headers: { cookie } });

describe("preferiti", () => {
  it("senza sessione: 401 e pagina al login", async () => {
    expect((await app.inject("/api/favorites")).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/favorites", payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: "DELETE", url: "/api/favorites/00000000-0000-0000-0000-000000000000" })).statusCode).toBe(401);
    expect((await app.inject("/preferiti")).headers.location).toBe("/auth/login?next=%2Fpreferiti");
  });

  it("Anna salva un volo della sua ricerca, una volta sola, e lo ritrova con prezzo e tratta", async () => {
    const anna = await login("anna");
    const s = await search(anna, "LHR");
    const offer = s.offers[0];
    const first = await add(anna, s.id, offer.providerOfferId);
    expect(first.statusCode).toBe(201);
    const again = await add(anna, s.id, offer.providerOfferId);
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(first.json().id);

    const mine = await list(anna);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: first.json().id, searchId: s.id, request: { origin: "FCO", destination: "LHR" }, provider: { testData: true } });
    expect(mine[0].offer).toEqual(offer);
    expect(await list(anna, `?searchId=${s.id}`)).toHaveLength(1);
    expect(await list(anna, "?searchId=00000000-0000-0000-0000-000000000000")).toEqual([]);
  });

  it("i preferiti di Anna sono di Anna: Luca non li vede, non li toglie e non salva dalle sue ricerche", async () => {
    const anna = await login("anna"), luca = await login("luca");
    const s = await search(anna, "CDG");
    const fav = (await add(anna, s.id, s.offers[0].providerOfferId)).json();

    expect(await list(luca)).toEqual([]);
    expect((await del(luca, fav.id)).statusCode).toBe(404);
    expect((await add(luca, s.id, s.offers[1].providerOfferId)).statusCode).toBe(404);
    expect((await list(anna)).map((f: { id: string }) => f.id)).toContain(fav.id);
  });

  it("una manager salva da ricerche altrui, ma i preferiti restano privati per tutti", async () => {
    const anna = await login("anna"), marta = await login("marta");
    const s = await search(anna, "MAD");
    const before = (await list(anna)).length;
    const r = await add(marta, s.id, s.offers[0].providerOfferId);
    expect(r.statusCode).toBe(201);
    expect((await list(marta)).map((f: { id: string }) => f.id)).toEqual([r.json().id]);
    expect(await list(anna)).toHaveLength(before);
    // anche manager e admin non toccano i preferiti degli altri
    const annas = (await list(anna))[0];
    expect((await del(marta, annas.id)).statusCode).toBe(404);
  });

  it("dati non validi o volo inesistente", async () => {
    const anna = await login("anna");
    const s = await search(anna, "AMS");
    expect((await add(anna, "non-un-uuid", "x")).statusCode).toBe(400);
    expect((await add(anna, s.id, "volo-inesistente")).statusCode).toBe(404);
    expect((await add(anna, "00000000-0000-0000-0000-000000000000", s.offers[0].providerOfferId)).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/favorites?searchId=x", headers: { cookie: anna } })).statusCode).toBe(400);
    expect((await del(anna, "nope")).statusCode).toBe(404);
  });

  it("togliere un preferito, e la ricerca cancellata porta via i suoi preferiti", async () => {
    const anna = await login("anna");
    const s = await search(anna, "BCN");
    const a = (await add(anna, s.id, s.offers[0].providerOfferId)).json();
    const b = (await add(anna, s.id, s.offers[1].providerOfferId)).json();
    expect((await del(anna, a.id)).statusCode).toBe(204);
    expect((await del(anna, a.id)).statusCode).toBe(404);
    expect((await list(anna, `?searchId=${s.id}`)).map((f: { id: string }) => f.id)).toEqual([b.id]);

    await handle.db.delete(searches).where(eq(searches.id, s.id));
    expect(await handle.db.select().from(favorites).where(eq(favorites.id, b.id))).toEqual([]);
  });
});

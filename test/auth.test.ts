import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { IdentityProvider, PendingLogin } from "../src/auth/oidc.js";
import { localPath, profileFrom, roleFor, type Claims } from "../src/auth/profile.js";
import { loadConfig } from "../src/config.js";
import { openDb, type DbHandle } from "../src/db/client.js";
import { auditEvents } from "../src/db/schema.js";
import { createMockProvider } from "../src/flights/providers/mock.js";

const policy = { adminGroup: "g-admin", managerGroup: "g-manager", adminUsers: ["boss@example.com"] };

describe("profilo dal token Entra", () => {
  it("ADMIN_USERS prima di tutto, poi App Roles, poi gruppi, altrimenti user", () => {
    expect(roleFor({ sub: "1", preferred_username: "Boss@Example.com", roles: ["User"] }, policy)).toBe("admin");
    expect(roleFor({ sub: "1", roles: ["Manager"], groups: ["g-admin"] }, policy)).toBe("manager");
    expect(roleFor({ sub: "1", groups: ["g-admin"] }, policy)).toBe("admin");
    expect(roleFor({ sub: "1", groups: ["g-manager"] }, policy)).toBe("manager");
    expect(roleFor({ sub: "1" }, policy)).toBe("user");
  });

  it("token senza gruppi per eccesso: profilo user e avviso", () => {
    let warned = "";
    expect(roleFor({ sub: "1", email: "a@example.com", _claim_names: {} }, policy, (e) => (warned = e))).toBe("user");
    expect(warned).toBe("a@example.com");
  });

  it("ospiti e utenti fuori dal gruppo obbligatorio non entrano", () => {
    const anna: Claims = { sub: "s", oid: "o", preferred_username: "anna@example.com", name: "Anna", groups: ["g-app"] };
    expect(() => profileFrom({ ...anna, acct: 1 }, policy)).toThrow(/ospiti/);
    expect(() => profileFrom({ ...anna, groups: [] }, { ...policy, requiredGroup: "g-app" })).toThrow(/non è abilitato/);
    expect(profileFrom(anna, { ...policy, requiredGroup: "g-app" })).toEqual({ subject: "o", email: "anna@example.com", name: "Anna", role: "user" });
  });

  it("dopo il login si torna solo a pagine di questa app", () => {
    expect(localPath("/storico?x=1")).toBe("/storico?x=1");
    expect(localPath("//altro.example")).toBeUndefined();
    expect(localPath("https://altro.example")).toBeUndefined();
    expect(localPath(42)).toBeUndefined();
  });
});

describe("configurazione dell'accesso", () => {
  const entra = { ENTRA_TENANT_ID: "t", ENTRA_CLIENT_ID: "c", ENTRA_CLIENT_SECRET: "s" };
  const secret = "x".repeat(40);
  it("senza Entra serve DEV_AUTH_BYPASS, e il bypass vale solo in locale", () => {
    expect(() => loadConfig({ APP_SECRET: secret })).toThrow(/ENTRA_TENANT_ID/);
    expect(() => loadConfig({})).toThrow(/APP_SECRET/);
    expect(() => loadConfig({ DEV_AUTH_BYPASS: "1", ...entra, APP_SECRET: secret })).toThrow(/solo in locale/);
    expect(() => loadConfig({ DEV_AUTH_BYPASS: "1", PUBLIC_URL: "https://voli.example.com" })).toThrow(/solo in locale/);
    expect(() => loadConfig({ DEV_AUTH_BYPASS: "1", NODE_ENV: "production", DATABASE_URL: "postgres://x" })).toThrow(/solo in locale/);
    expect(() => loadConfig({ ...entra, APP_SECRET: "corto" })).toThrow(/troppo corto/);
    expect(loadConfig({ ...entra, APP_SECRET: secret }).entra).toEqual({ tenantId: "t", clientId: "c", clientSecret: "s" });
  });
});

/** Entra finto: il codice nella callback dice chi sta entrando. */
function fakeIdentity(people: Record<string, Claims>): IdentityProvider & { lastCallback?: string } {
  const fake: IdentityProvider & { lastCallback?: string } = {
    async start(callbackUrl, returnTo) {
      fake.lastCallback = callbackUrl;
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
  return fake;
}

describe("login e visibilità delle ricerche", () => {
  let handle: DbHandle;
  let app: FastifyInstance;
  const identity = fakeIdentity({
    anna: { sub: "1", oid: "oid-anna", preferred_username: "anna@example.com", name: "Anna", groups: ["g-app"] },
    bruno: { sub: "2", oid: "oid-bruno", preferred_username: "bruno@example.com", name: "Bruno", groups: ["g-app"] },
    marta: { sub: "3", oid: "oid-marta", preferred_username: "marta@example.com", name: "Marta", groups: ["g-app", "g-manager"] },
    ospite: { sub: "4", oid: "oid-x", preferred_username: "x@other.example", name: "X", groups: ["g-app"], acct: 1 },
    fuori: { sub: "5", oid: "oid-y", preferred_username: "y@example.com", name: "Y", groups: [] },
  });

  beforeAll(async () => {
    handle = await openDb({ pgliteDir: "memory://" });
    const config = loadConfig({
      APP_SECRET: "segreto-di-test-lungo-almeno-trentadue-caratteri",
      ENTRA_TENANT_ID: "t", ENTRA_CLIENT_ID: "c", ENTRA_CLIENT_SECRET: "s",
      ENTRA_REQUIRED_GROUP: "g-app", ENTRA_MANAGER_GROUP: "g-manager",
      PUBLIC_URL: "https://voli.example.test",
    });
    app = await buildApp({ config, db: handle.db, provider: createMockProvider({ today: () => new Date("2026-11-30T00:00:00Z") }), identity });
  });
  afterAll(async () => {
    await app.close();
    await handle.close();
  });

  // il valore in r.cookies è già decodificato: il browser rimanda quello codificato
  const cookieOf = (r: LightMyRequestResponse) => {
    const c = r.cookies.find((x) => x.name === "voli_session");
    return c ? `voli_session=${encodeURIComponent(c.value)}` : "";
  };
  async function login(code: string, next = "/storico") {
    const start = await app.inject(`/auth/entra?next=${encodeURIComponent(next)}`);
    expect(start.statusCode).toBe(302);
    const state = new URL(start.headers.location as string).searchParams.get("state");
    const back = await app.inject({ url: `/auth/callback?code=${code}&state=${state}`, headers: { cookie: cookieOf(start) } });
    return { cookie: cookieOf(back), res: back };
  }

  it("con solo Entra, /auth/login porta subito a Microsoft", async () => {
    const r = await app.inject("/auth/login?next=%2Fstorico");
    expect(r.headers.location).toBe("/auth/entra?next=%2Fstorico");
    expect((await app.inject({ method: "POST", url: "/auth/password/login", payload: {} })).statusCode).toBe(404);
  });

  it("senza sessione: pagine al login, API 401; salute e file statici liberi", async () => {
    const page = await app.inject("/storico");
    expect(page.statusCode).toBe(302);
    expect(page.headers.location).toBe("/auth/login?next=%2Fstorico");
    expect((await app.inject("/api/searches")).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/searches", payload: {} })).statusCode).toBe(401);
    expect((await app.inject("/api/health")).statusCode).toBe(200);
    expect((await app.inject("/static/ui/app.css")).statusCode).toBe(200);
  });

  it("login: ritorno su PUBLIC_URL, cookie HttpOnly e Secure, poi la pagina chiesta", async () => {
    const { cookie, res } = await login("anna", "/storico");
    expect(identity.lastCallback).toBe("https://voli.example.test/auth/callback");
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/storico");
    const c = res.cookies.find((x) => x.name === "voli_session")!;
    expect(c.httpOnly).toBe(true);
    expect(c.secure).toBe(true);
    const me = await app.inject({ url: "/api/me", headers: { cookie } });
    expect(me.json()).toMatchObject({ name: "Anna", email: "anna@example.com", role: "user", seesAll: false });
  });

  it("callback senza login avviato o con codice non valido: 400", async () => {
    expect((await app.inject("/auth/callback?code=anna&state=x")).statusCode).toBe(400);
    const start = await app.inject("/auth/entra");
    const state = new URL(start.headers.location as string).searchParams.get("state");
    const bad = await app.inject({ url: `/auth/callback?code=nessuno&state=${state}`, headers: { cookie: cookieOf(start) } });
    expect(bad.statusCode).toBe(400);
  });

  it("ospiti e utenti fuori gruppo: 403, registrati nell'audit", async () => {
    expect((await login("ospite")).res.statusCode).toBe(403);
    expect((await login("fuori")).res.statusCode).toBe(403);
    const denied = (await handle.db.select().from(auditEvents)).filter((e) => e.action === "login.denied");
    expect(denied.map((e) => e.detail.who)).toEqual(expect.arrayContaining(["x@other.example", "y@example.com"]));
  });

  it("un user vede solo le proprie ricerche, un manager tutte", async () => {
    const anna = (await login("anna")).cookie, bruno = (await login("bruno")).cookie, marta = (await login("marta")).cookie;
    const search = (cookie: string, destination: string) =>
      app.inject({ method: "POST", url: "/api/searches", headers: { cookie }, payload: { origin: "FCO", destination, departDate: "2027-02-01" } }).then((r) => r.json());
    const a = await search(anna, "LHR");
    const b = await search(bruno, "CDG");
    expect(a.by).toBe("Anna");

    const list = async (cookie: string, qs = "") => (await app.inject({ url: `/api/searches${qs}`, headers: { cookie } })).json().searches;
    expect((await list(anna)).map((s: { id: string }) => s.id)).toEqual([a.id]);
    expect((await app.inject({ url: `/api/searches/${b.id}`, headers: { cookie: anna } })).statusCode).toBe(404);
    // anche i filtri: la ricerca di un altro non esiste
    expect((await app.inject({ method: "POST", url: `/api/searches/${b.id}/filters`, headers: { cookie: anna }, payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: `/api/searches/${b.id}/filters`, headers: { cookie: marta }, payload: {} })).statusCode).toBe(200);

    const all = await list(marta);
    expect(all.map((s: { id: string }) => s.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(all.find((s: { id: string }) => s.id === b.id).by).toBe("Bruno");
    expect(await list(marta, "?mine=1")).toEqual([]);
    expect((await app.inject({ url: `/api/searches/${b.id}`, headers: { cookie: marta } })).statusCode).toBe(200);
  });

  it("uscita: la sessione non vale più", async () => {
    const { cookie } = await login("anna");
    const out = await app.inject({ url: "/auth/logout", headers: { cookie } });
    expect(out.headers.location).toBe("/auth/uscito");
    expect((await app.inject({ url: "/api/me", headers: { cookie: cookieOf(out) } })).statusCode).toBe(401);
  });
});

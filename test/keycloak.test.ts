import { eq } from "drizzle-orm";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { IdentityProvider, PendingLogin } from "../src/auth/oidc.js";
import { profileFromKeycloak, type Claims } from "../src/auth/profile.js";
import { loadConfig } from "../src/config.js";
import { openDb, type DbHandle } from "../src/db/client.js";
import { auditEvents, users } from "../src/db/schema.js";
import { createMockProvider } from "../src/flights/providers/mock.js";

const secret = "x".repeat(40);
const kc = { KEYCLOAK_ISSUER: "http://localhost:8180/realms/voli", KEYCLOAK_CLIENT_ID: "configuratore-voli", KEYCLOAK_CLIENT_SECRET: "s" };

describe("configurazione di Keycloak", () => {
  it("tutte e tre le variabili o nessuna", () => {
    expect(loadConfig({ APP_SECRET: secret, ...kc }).keycloak).toEqual({
      issuer: "http://localhost:8180/realms/voli", internalUrl: undefined, clientId: "configuratore-voli", clientSecret: "s", allowHttp: true,
    });
    expect(() => loadConfig({ APP_SECRET: secret, KEYCLOAK_ISSUER: kc.KEYCLOAK_ISSUER })).toThrow(/servono KEYCLOAK_ISSUER/);
    // l'indirizzo interno da solo (docker compose lo imposta sempre) non attiva Keycloak
    expect(loadConfig({ APP_SECRET: secret, LOCAL_AUTH: "1", KEYCLOAK_INTERNAL_URL: "http://keycloak:8080/realms/voli" }).keycloak).toBeUndefined();
  });

  it("HTTP solo con Keycloak sulla stessa macchina; altrove HTTPS", () => {
    expect(() => loadConfig({ APP_SECRET: secret, ...kc, KEYCLOAK_ISSUER: "http://sso.example.com/realms/voli" })).toThrow(/solo su localhost/);
    expect(() => loadConfig({ APP_SECRET: secret, ...kc, KEYCLOAK_ISSUER: "http://mac.local/realms/voli" })).toThrow(/solo su localhost/);
    expect(loadConfig({ APP_SECRET: secret, ...kc, KEYCLOAK_ISSUER: "https://sso.example.com/realms/voli/" }).keycloak).toMatchObject({
      issuer: "https://sso.example.com/realms/voli", allowHttp: false,
    });
    expect(() => loadConfig({ APP_SECRET: secret, ...kc, KEYCLOAK_ISSUER: "https://sso.example.com/realms/voli", KEYCLOAK_INTERNAL_URL: "http://keycloak:8080/realms/voli" })).toThrow(/KEYCLOAK_INTERNAL_URL/);
    expect(() => loadConfig({ APP_SECRET: secret, ...kc, KEYCLOAK_ISSUER: "http://localhost:8180/" })).toThrow(/realms/);
  });

  it("niente utente di sviluppo insieme a Keycloak", () => {
    expect(() => loadConfig({ DEV_AUTH_BYPASS: "1", ...kc })).toThrow(/solo in locale/);
  });
});

describe("profilo dal token Keycloak", () => {
  const base: Claims = { sub: "abc", email: "giulia@example.com", email_verified: true, name: "Giulia" };
  it("ruoli del realm, subject distinto da Entra e dagli account locali", () => {
    expect(profileFromKeycloak(base, [])).toEqual({ subject: "keycloak:abc", email: "giulia@example.com", name: "Giulia", role: "user" });
    expect(profileFromKeycloak({ ...base, roles: ["default-roles-voli", "manager"] }, []).role).toBe("manager");
    expect(profileFromKeycloak({ ...base, roles: ["admin"] }, []).role).toBe("admin");
    expect(profileFromKeycloak(base, ["giulia@example.com"]).role).toBe("admin");
  });
  it("serve un'email verificata", () => {
    expect(() => profileFromKeycloak({ ...base, email_verified: false }, ["giulia@example.com"])).toThrow(/non è verificata/);
    expect(() => profileFromKeycloak({ sub: "x", email_verified: true }, [])).toThrow(/non ha un'email/);
    // preferred_username (lo username di Keycloak) non vale come email per ADMIN_USERS
    expect(() => profileFromKeycloak({ sub: "x", preferred_username: "boss@example.com" }, ["boss@example.com"])).toThrow();
  });
});

/** Keycloak finto: il codice nella callback dice chi sta entrando. */
function fakeKeycloak(people: Record<string, Claims>) {
  const fake: IdentityProvider & { lastCallback?: string; lastLogout?: { to: string; idToken?: string } } = {
    async start(callbackUrl, returnTo) {
      fake.lastCallback = callbackUrl;
      const pending: PendingLogin = { state: `st${Math.random().toString(36).slice(2)}`, nonce: "n", verifier: "v", ...(returnTo ? { returnTo } : {}) };
      return { redirectTo: new URL(`http://localhost:8180/realms/voli/protocol/openid-connect/auth?state=${pending.state}`), pending };
    },
    async finish(url, pending) {
      if (url.searchParams.get("state") !== pending.state) throw new Error("state diverso");
      const who = people[url.searchParams.get("code") ?? ""];
      if (!who) throw new Error("codice sconosciuto");
      return { claims: who, idToken: `id-token-di-${who.sub}` };
    },
    async logoutUrl(to, idToken) {
      fake.lastLogout = { to, ...(idToken ? { idToken } : {}) };
      return new URL(`http://localhost:8180/realms/voli/protocol/openid-connect/logout?post_logout_redirect_uri=${encodeURIComponent(to)}`);
    },
  };
  return fake;
}

describe("accesso con Keycloak", () => {
  let handle: DbHandle;
  let app: FastifyInstance;
  const keycloak = fakeKeycloak({
    giulia: { sub: "kc-giulia", email: "giulia@example.com", email_verified: true, name: "Giulia", roles: ["default-roles-voli"] },
    paolo: { sub: "kc-paolo", email: "paolo@example.com", email_verified: true, name: "Paolo", roles: ["manager"] },
    nonverificata: { sub: "kc-x", email: "x@example.com", email_verified: false, name: "X" },
  });

  beforeAll(async () => {
    handle = await openDb({ pgliteDir: "memory://" });
    const config = loadConfig({ APP_SECRET: secret, ...kc, PUBLIC_URL: "http://localhost:8090" });
    app = await buildApp({ config, db: handle.db, provider: createMockProvider({ today: () => new Date("2026-11-30T00:00:00Z") }), keycloak });
  });
  afterAll(async () => {
    await app.close();
    await handle.close();
  });

  const cookieOf = (r: LightMyRequestResponse) => {
    const c = r.cookies.find((x) => x.name === "voli_session");
    return c ? `voli_session=${encodeURIComponent(c.value)}` : "";
  };
  async function login(code: string, next = "/storico") {
    const start = await app.inject(`/auth/keycloak?next=${encodeURIComponent(next)}`);
    expect(start.statusCode).toBe(302);
    const state = new URL(start.headers.location as string).searchParams.get("state");
    const back = await app.inject({ url: `/auth/keycloak/callback?code=${code}&state=${state}`, headers: { cookie: cookieOf(start) } });
    return { cookie: cookieOf(back), res: back, start };
  }

  it("con solo Keycloak, /auth/login porta subito a Keycloak; le opzioni lo dicono", async () => {
    expect((await app.inject("/auth/login?next=%2Fstorico")).headers.location).toBe("/auth/keycloak?next=%2Fstorico");
    expect((await app.inject("/auth/options")).json()).toEqual({ entra: false, keycloak: true, password: false, signup: false });
    expect((await app.inject("/auth/entra")).statusCode).toBe(404);
  });

  it("login: ritorno sulla callback di Keycloak, poi la pagina chiesta, ruolo dal realm", async () => {
    const { cookie, res } = await login("paolo");
    expect(keycloak.lastCallback).toBe("http://localhost:8090/auth/keycloak/callback");
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/storico");
    const me = (await app.inject({ url: "/api/me", headers: { cookie } })).json();
    expect(me).toMatchObject({ name: "Paolo", email: "paolo@example.com", role: "manager" });
    const [row] = await handle.db.select().from(users).where(eq(users.subject, "keycloak:kc-paolo"));
    expect(row?.role).toBe("manager");
  });

  it("email non verificata: 403 e riga nell'audit", async () => {
    const { res } = await login("nonverificata");
    expect(res.statusCode).toBe(403);
    const denied = (await handle.db.select().from(auditEvents)).filter((e) => e.action === "login.denied");
    expect(JSON.stringify(denied.at(-1)?.detail)).toContain("keycloak");
  });

  it("ritorno senza login avviato, con lo state sbagliato o con un codice non valido: 400", async () => {
    const start = await app.inject("/auth/keycloak");
    const state = new URL(start.headers.location as string).searchParams.get("state");
    expect((await app.inject(`/auth/keycloak/callback?code=giulia&state=${state}`)).statusCode).toBe(400); // senza cookie
    expect((await app.inject({ url: "/auth/keycloak/callback?code=giulia&state=altro", headers: { cookie: cookieOf(start) } })).statusCode).toBe(400);
    expect((await app.inject({ url: `/auth/keycloak/callback?code=sconosciuto&state=${state}`, headers: { cookie: cookieOf(start) } })).statusCode).toBe(400);
  });

  it("uscita: chiude la sessione dell'app e anche quella di Keycloak, con l'id_token come prova", async () => {
    const { cookie } = await login("giulia");
    const out = await app.inject({ url: "/auth/logout", headers: { cookie } });
    expect(out.statusCode).toBe(302);
    expect(out.headers.location).toContain("http://localhost:8180/realms/voli/protocol/openid-connect/logout");
    expect(keycloak.lastLogout).toEqual({ to: "http://localhost:8090/auth/uscito", idToken: "id-token-di-kc-giulia" });
    const after = cookieOf(out);
    expect((await app.inject({ url: "/api/me", headers: { cookie: after } })).statusCode).toBe(401);
  });
});

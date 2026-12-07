import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/auth/password.js";
import { upsertLocalAccount } from "../src/auth/users.js";
import { loadConfig } from "../src/config.js";
import { openDb, type DbHandle } from "../src/db/client.js";
import { auditEvents, users } from "../src/db/schema.js";
import { createMockProvider } from "../src/flights/providers/mock.js";

let handle: DbHandle;
let app: FastifyInstance;
const ORIGIN = "http://localhost:8090";

beforeAll(async () => {
  handle = await openDb({ pgliteDir: "memory://" });
  const config = loadConfig({
    APP_SECRET: "segreto-di-test-lungo-almeno-trentadue-caratteri",
    LOCAL_AUTH: "1",
    LOCAL_SIGNUP: "1",
    PUBLIC_URL: ORIGIN,
    // non deve valere per chi si registra da solo: l'email non è verificata
    ADMIN_USERS: "boss@example.com",
  });
  app = await buildApp({ config, db: handle.db, provider: createMockProvider() });
  await upsertLocalAccount(handle.db, { email: "Marta@Example.com", name: "Marta", role: "manager", passwordHash: await hashPassword("password-di-marta") });
});
afterAll(async () => {
  await app.close();
  await handle.close();
});

const cookieOf = (r: LightMyRequestResponse) => {
  const c = r.cookies.find((x) => x.name === "voli_session");
  return c ? `voli_session=${encodeURIComponent(c.value)}` : "";
};
const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url, payload, headers: { origin: ORIGIN, ...headers } });
const loginAs = (email: string, password: string, ip = "10.0.0.1") =>
  app.inject({ method: "POST", url: "/auth/password/login", payload: { email, password, next: "/storico" }, headers: { origin: ORIGIN }, remoteAddress: ip });
const me = (cookie: string) => app.inject({ url: "/api/me", headers: { cookie } });

describe("accesso con email e password", () => {
  it("la pagina di accesso e le opzioni attive", async () => {
    const page = await app.inject("/auth/login?next=%2Fstorico");
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('id="login-form"');
    expect((await app.inject("/auth/options")).json()).toEqual({ entra: false, keycloak: false, password: true, signup: true });
    expect((await app.inject("/auth/entra")).statusCode).toBe(404);
  });

  it("accesso riuscito: cookie di sessione, ritorno alla pagina chiesta, ruolo dal database", async () => {
    const r = await loginAs("  marta@example.COM ", "password-di-marta");
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ redirect: "/storico" });
    const c = r.cookies.find((x) => x.name === "voli_session")!;
    expect(c.httpOnly).toBe(true);
    // in sviluppo su http://localhost il cookie non è Secure, altrimenti Safari non lo terrebbe
    expect(c.secure).toBeFalsy();
    expect((await me(cookieOf(r))).json()).toMatchObject({ name: "Marta", email: "marta@example.com", role: "manager", seesAll: true });
  });

  it("password sbagliata ed email inesistente: stesso messaggio, 401, registrati nell'audit", async () => {
    const wrong = await loginAs("marta@example.com", "non-e-questa", "10.0.0.2");
    const nobody = await loginAs("nessuno@example.com", "non-e-questa", "10.0.0.2");
    expect(wrong.statusCode).toBe(401);
    expect(nobody.statusCode).toBe(401);
    expect(wrong.json().detail).toBe(nobody.json().detail);
    const failed = (await handle.db.select().from(auditEvents)).filter((e) => e.action === "login.password.failed");
    expect(failed.length).toBeGreaterThanOrEqual(2);
  });

  it("dopo 5 tentativi falliti: 429 anche con la password giusta, con Retry-After", async () => {
    for (let i = 0; i < 5; i++) expect((await loginAs("marta@example.com", "sbagliata-123", "10.0.0.3")).statusCode).toBe(401);
    const blocked = await loginAs("marta@example.com", "password-di-marta", "10.0.0.3");
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    // da un altro IP la stessa persona entra
    expect((await loginAs("marta@example.com", "password-di-marta", "10.0.0.4")).statusCode).toBe(200);
  });

  it("richieste da un altro sito o non JSON: rifiutate", async () => {
    const other = await post("/auth/password/login", { email: "marta@example.com", password: "password-di-marta" }, { origin: "https://evil.example" });
    expect(other.statusCode).toBe(403);
    const form = await app.inject({
      method: "POST",
      url: "/auth/password/login",
      payload: "email=marta@example.com&password=password-di-marta",
      headers: { "content-type": "text/plain", origin: ORIGIN },
    });
    expect(form.statusCode).toBe(415);
  });

  it("dopo il login si torna solo a pagine dell'app", async () => {
    const r = await app.inject({ method: "POST", url: "/auth/password/login", payload: { email: "marta@example.com", password: "password-di-marta", next: "//evil.example" }, headers: { origin: ORIGIN }, remoteAddress: "10.0.0.5" });
    expect(r.json().redirect).toBe("/");
  });
});

describe("registrazione", () => {
  it("crea un account user, entra subito, e la password nel database non è in chiaro", async () => {
    const r = await post("/auth/password/register", { name: "Luca", email: "Luca@Example.com", password: "una-password-sicura", next: "/" });
    expect(r.statusCode).toBe(201);
    expect((await me(cookieOf(r))).json()).toMatchObject({ name: "Luca", email: "luca@example.com", role: "user" });
    const [row] = await handle.db.select().from(users).where(eq(users.email, "luca@example.com"));
    expect(row!.passwordHash).toMatch(/^scrypt\$/);
    expect(row!.passwordHash).not.toContain("una-password-sicura");
  });

  it("chi si registra con un'email di ADMIN_USERS resta user", async () => {
    const r = await post("/auth/password/register", { name: "Finto capo", email: "boss@example.com", password: "voglio-essere-admin" });
    expect((await me(cookieOf(r))).json().role).toBe("user");
  });

  it("email già registrata: 409; dati non validi: 400 con il campo", async () => {
    const dup = await post("/auth/password/register", { name: "Altro", email: "luca@example.com", password: "un-altra-password" });
    expect(dup.statusCode).toBe(409);
    const weak = await post("/auth/password/register", { name: "Eva", email: "eva@example.com", password: "corta" });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().errors[0].path).toBe("password");
    const bad = await post("/auth/password/register", { name: "", email: "non-un-email", password: "una-password-sicura" });
    expect(bad.json().errors.map((e: { path: string }) => e.path)).toEqual(expect.arrayContaining(["name", "email"]));
  });

  it("un cambio di ruolo nel database vale subito; un account cancellato perde la sessione", async () => {
    const r = await post("/auth/password/register", { name: "Sara", email: "sara@example.com", password: "password-di-sara" });
    const cookie = cookieOf(r);
    await handle.db.update(users).set({ role: "admin" }).where(eq(users.email, "sara@example.com"));
    // al login l'utente si rilegge dal database
    const again = await loginAs("sara@example.com", "password-di-sara", "10.0.0.9");
    expect((await me(cookieOf(again))).json().role).toBe("admin");
    await handle.db.delete(users).where(eq(users.email, "sara@example.com"));
    const fresh = await buildApp({ config: loadConfig({ APP_SECRET: "segreto-di-test-lungo-almeno-trentadue-caratteri", LOCAL_AUTH: "1", PUBLIC_URL: ORIGIN }), db: handle.db, provider: createMockProvider() });
    expect((await fresh.inject({ url: "/api/me", headers: { cookie } })).statusCode).toBe(401);
    await fresh.close();
  });
});

describe("registrazione disattivata", () => {
  it("senza LOCAL_SIGNUP: niente registrazione, l'accesso resta", async () => {
    const closed = await buildApp({ config: loadConfig({ APP_SECRET: "segreto-di-test-lungo-almeno-trentadue-caratteri", LOCAL_AUTH: "1", PUBLIC_URL: ORIGIN }), db: handle.db, provider: createMockProvider() });
    const r = await closed.inject({ method: "POST", url: "/auth/password/register", payload: { name: "X", email: "x@example.com", password: "una-password-sicura" }, headers: { origin: ORIGIN } });
    expect(r.statusCode).toBe(404);
    expect((await closed.inject("/auth/options")).json()).toEqual({ entra: false, keycloak: false, password: true, signup: false });
    await closed.close();
  });

  it("configurazioni incoerenti rifiutate all'avvio", () => {
    expect(() => loadConfig({ APP_SECRET: "x".repeat(40), LOCAL_SIGNUP: "1" })).toThrow(/richiede LOCAL_AUTH/);
    expect(() => loadConfig({ DEV_AUTH_BYPASS: "1", LOCAL_AUTH: "1" })).toThrow(/solo in locale/);
  });
});

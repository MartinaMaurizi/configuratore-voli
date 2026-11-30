import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { attemptLimiter } from "../src/auth/attempts.js";
import { hashPassword } from "../src/auth/password.js";
import { upsertLocalAccount } from "../src/auth/users.js";
import { loadConfig } from "../src/config.js";
import { openDb, type DbHandle } from "../src/db/client.js";
import { loginFailures } from "../src/db/schema.js";
import { createMockProvider } from "../src/flights/providers/mock.js";

let h: DbHandle;
beforeAll(async () => {
  h = await openDb({ pgliteDir: "memory://" });
});
afterAll(async () => h.close());

describe("limite ai tentativi nel database", () => {
  it("blocca IP+email dopo 5 errori per 15 minuti, poi riapre; altre email e altri IP restano liberi", async () => {
    let t = Date.parse("2027-01-01T10:00:00Z");
    const l = attemptLimiter(h.db, { now: () => t });
    for (let i = 0; i < 5; i++) {
      expect(await l.blockedFor("1.1.1.1", "a@x.it")).toBe(0);
      await l.fail("1.1.1.1", "a@x.it");
      t += 1000;
    }
    // il primo errore è a t0: il blocco finisce a t0 + 15 min
    expect(await l.blockedFor("1.1.1.1", "a@x.it")).toBe(15 * 60 - 5);
    expect(await l.blockedFor("1.1.1.1", "b@x.it")).toBe(0);
    expect(await l.blockedFor("2.2.2.2", "a@x.it")).toBe(0);
    t += 15 * 60_000;
    expect(await l.blockedFor("1.1.1.1", "a@x.it")).toBe(0);
  });

  it("blocca un IP che prova molte email; un accesso riuscito azzera solo la sua coppia", async () => {
    const l = attemptLimiter(h.db, { perIp: 3, now: () => Date.parse("2027-02-01T10:00:00Z") });
    await l.fail("9.9.9.9", "a@x.it");
    await l.fail("9.9.9.9", "b@x.it");
    await l.succeed("9.9.9.9", "a@x.it");
    await l.fail("9.9.9.9", "c@x.it");
    expect(await l.blockedFor("9.9.9.9", "d@x.it")).toBeGreaterThan(0);
  });

  it("le righe fuori dalla finestra si cancellano da sole", async () => {
    let t = Date.parse("2027-03-01T10:00:00Z");
    const l = attemptLimiter(h.db, { now: () => t });
    await l.fail("5.5.5.5", "z@x.it");
    t += 16 * 60_000;
    await l.fail("6.6.6.6", "y@x.it");
    const keys = (await h.db.select().from(loginFailures)).map((r) => r.key);
    expect(keys.some((k) => k.includes("5.5.5.5"))).toBe(false);
  });
});

describe("due copie dell'app sullo stesso database", () => {
  const ORIGIN = "http://localhost:8090";
  const env = { APP_SECRET: "segreto-condiviso-fra-le-copie-lungo-abbastanza", LOCAL_AUTH: "1", PUBLIC_URL: ORIGIN };
  let a: FastifyInstance;
  let b: FastifyInstance;

  beforeAll(async () => {
    a = await buildApp({ config: loadConfig(env), db: h.db, provider: createMockProvider() });
    b = await buildApp({ config: loadConfig(env), db: h.db, provider: createMockProvider() });
    await upsertLocalAccount(h.db, { email: "anna@example.com", name: "Anna", role: "user", passwordHash: await hashPassword("password-di-anna") });
  });
  afterAll(async () => {
    await a.close();
    await b.close();
  });

  const login = (app: FastifyInstance, password: string) =>
    app.inject({ method: "POST", url: "/auth/password/login", payload: { email: "anna@example.com", password }, headers: { origin: ORIGIN }, remoteAddress: "10.9.9.9" });

  it("i tentativi falliti su una copia contano anche sull'altra", async () => {
    for (let i = 0; i < 3; i++) expect((await login(a, "sbagliata-123")).statusCode).toBe(401);
    for (let i = 0; i < 2; i++) expect((await login(b, "sbagliata-123")).statusCode).toBe(401);
    expect((await login(a, "password-di-anna")).statusCode).toBe(429);
    expect((await login(b, "password-di-anna")).statusCode).toBe(429);
  });

  it("una sessione aperta su una copia vale sull'altra (cookie cifrato con la stessa chiave)", async () => {
    const ok = await a.inject({ method: "POST", url: "/auth/password/login", payload: { email: "anna@example.com", password: "password-di-anna" }, headers: { origin: ORIGIN }, remoteAddress: "10.8.8.8" });
    expect(ok.statusCode).toBe(200);
    const c = ok.cookies.find((x) => x.name === "voli_session")!;
    const me = await b.inject({ url: "/api/me", headers: { cookie: `voli_session=${encodeURIComponent(c.value)}` } });
    expect(me.json()).toMatchObject({ email: "anna@example.com" });
  });
});

describe("X-Forwarded-For e limite ai tentativi", () => {
  const ORIGIN = "http://localhost:8090";
  const base = { APP_SECRET: "segreto-condiviso-fra-le-copie-lungo-abbastanza", LOCAL_AUTH: "1", PUBLIC_URL: ORIGIN };

  async function tries(trustProxy: boolean) {
    const app = await buildApp({ config: loadConfig({ ...base, ...(trustProxy ? { TRUST_PROXY: "1" } : {}) }), db: h.db, provider: createMockProvider() });
    await upsertLocalAccount(h.db, { email: `xff-${trustProxy}@example.com`, name: "X", role: "user", passwordHash: await hashPassword("password-giusta-xff") });
    const codes: number[] = [];
    // ogni tentativo dichiara un IP inventato diverso
    for (let i = 0; i < 6; i++) {
      const r = await app.inject({
        method: "POST",
        url: "/auth/password/login",
        payload: { email: `xff-${trustProxy}@example.com`, password: "sbagliata-xff" },
        headers: { origin: ORIGIN, "x-forwarded-for": `203.0.113.${i}` },
        remoteAddress: "10.7.7.7",
      });
      codes.push(r.statusCode);
    }
    await app.close();
    return codes;
  }

  it("senza proxy fidato, cambiare X-Forwarded-For non aggira il blocco", async () => {
    expect((await tries(false)).at(-1)).toBe(429);
  });

  it("con TRUST_PROXY=1 l'IP è quello dichiarato dal proxy (Caddy lo riscrive)", async () => {
    expect((await tries(true)).every((c) => c === 401)).toBe(true);
  });
});

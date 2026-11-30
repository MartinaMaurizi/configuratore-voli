import { describe, expect, it } from "vitest";
import { attemptLimiter, hashPassword, passwordProblem, verifyPassword } from "../src/auth/password.js";

describe("hash delle password", () => {
  it("non salva mai la password in chiaro e la verifica", async () => {
    const h = await hashPassword("cavallo-batteria-graffetta");
    expect(h).toMatch(/^scrypt\$32768\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(h).not.toContain("cavallo");
    expect(await verifyPassword("cavallo-batteria-graffetta", h)).toBe(true);
    expect(await verifyPassword("cavallo-batteria-graffettA", h)).toBe(false);
  });

  it("sale casuale: la stessa password dà hash diversi", async () => {
    expect(await hashPassword("stessa-password-123")).not.toBe(await hashPassword("stessa-password-123"));
  });

  it("un valore salvato non valido non fa entrare", async () => {
    expect(await verifyPassword("x", "")).toBe(false);
    expect(await verifyPassword("x", "md5$abc")).toBe(false);
  });

  it("regole minime", () => {
    expect(passwordProblem("corta", "a@example.com")).toMatch(/almeno 10/);
    expect(passwordProblem("a@example.com", "A@example.com ")).toMatch(/uguale all'email/);
    expect(passwordProblem("una-password-lunga", "a@example.com")).toBeNull();
  });
});

describe("limite ai tentativi", () => {
  it("blocca la coppia IP+email dopo 5 errori per 15 minuti, poi riapre", () => {
    let t = 0;
    const l = attemptLimiter({ now: () => t });
    for (let i = 0; i < 5; i++) {
      expect(l.blockedFor("1.1.1.1", "a@x.it")).toBe(0);
      l.fail("1.1.1.1", "a@x.it");
    }
    expect(l.blockedFor("1.1.1.1", "a@x.it")).toBe(900);
    expect(l.blockedFor("1.1.1.1", "b@x.it")).toBe(0); // altra email dallo stesso IP: libera
    expect(l.blockedFor("2.2.2.2", "a@x.it")).toBe(0); // stessa email da un altro IP: libera
    t = 15 * 60_000 + 1;
    expect(l.blockedFor("1.1.1.1", "a@x.it")).toBe(0);
  });

  it("blocca un IP che prova molte email; un accesso riuscito azzera solo la sua coppia", () => {
    const l = attemptLimiter({ perIp: 3, now: () => 0 });
    l.fail("9.9.9.9", "a@x.it");
    l.fail("9.9.9.9", "b@x.it");
    l.succeed("9.9.9.9", "a@x.it");
    l.fail("9.9.9.9", "c@x.it");
    expect(l.blockedFor("9.9.9.9", "d@x.it")).toBeGreaterThan(0);
  });
});

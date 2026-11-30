import { describe, expect, it } from "vitest";
import { hashPassword, passwordProblem, verifyPassword } from "../src/auth/password.js";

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

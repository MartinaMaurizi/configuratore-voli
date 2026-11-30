import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalAccount, planRemoval, removeLocalAccounts, upsertLocalAccount } from "../src/auth/users.js";
import { openDb, type DbHandle } from "../src/db/client.js";
import { auditEvents, offers, searches, users } from "../src/db/schema.js";
import { createMockProvider } from "../src/flights/providers/mock.js";
import { runSearch } from "../src/flights/service.js";
import { SearchRequest } from "../src/flights/types.js";

let h: DbHandle;
const mock = createMockProvider({ today: () => new Date("2026-11-30T00:00:00Z") });
const req = SearchRequest.parse({ origin: "FCO", destination: "LHR", departDate: "2027-02-01" });

async function account(email: string, role: "user" | "admin" = "user") {
  const a = await createLocalAccount(h.db, { email, name: email.split("@")[0]!, role, passwordHash: "scrypt$1$1$1$x$y" });
  return a!;
}

beforeAll(async () => {
  h = await openDb({ pgliteDir: "memory://" });
});
afterAll(async () => h.close());

describe("eliminazione degli account", () => {
  it("piano: account trovati, ricerche, email sconosciute; nessuna modifica", async () => {
    const a = await account("prova1@example.com");
    await runSearch(h.db, { id: a.id, email: a.email, name: a.name, role: "user" }, mock, req);
    const plan = await planRemoval(h.db, ["Prova1@Example.com ", "nessuno@example.com"]);
    expect(plan.found).toEqual([expect.objectContaining({ email: "prova1@example.com", searches: 1 })]);
    expect(plan.missing).toEqual(["nessuno@example.com"]);
    expect(plan.removesLastAdmin).toBe(false);
    expect(await h.db.select().from(users).where(eq(users.id, a.id))).toHaveLength(1);
  });

  it("senza --with-searches le ricerche restano senza autore; audit registrato", async () => {
    const [a] = (await planRemoval(h.db, ["prova1@example.com"])).found;
    expect(await removeLocalAccounts(h.db, [a!.id])).toBe(1);
    expect(await h.db.select().from(users).where(eq(users.id, a!.id))).toHaveLength(0);
    const left = await h.db.select().from(searches);
    expect(left.length).toBeGreaterThan(0);
    expect(left.every((s) => s.userId === null)).toBe(true);
    const log = await h.db.select().from(auditEvents).where(eq(auditEvents.action, "user.removed"));
    expect(log.map((e) => e.detail.email)).toContain("prova1@example.com");
  });

  it("con --with-searches spariscono anche ricerche e offerte", async () => {
    const b = await account("prova2@example.com");
    const s = await runSearch(h.db, { id: b.id, email: b.email, name: b.name, role: "user" }, mock, req);
    await removeLocalAccounts(h.db, [b.id], { withSearches: true });
    expect(await h.db.select().from(searches).where(eq(searches.id, s.id))).toHaveLength(0);
    expect(await h.db.select().from(offers).where(eq(offers.searchId, s.id))).toHaveLength(0);
  });

  it("segnala l'eliminazione dell'ultimo admin, non se ne resta un altro", async () => {
    await account("capo1@example.com", "admin");
    expect((await planRemoval(h.db, ["capo1@example.com"])).removesLastAdmin).toBe(true);
    await upsertLocalAccount(h.db, { email: "capo2@example.com", name: "Capo 2", role: "admin", passwordHash: "scrypt$1$1$1$x$y" });
    expect((await planRemoval(h.db, ["capo1@example.com"])).removesLastAdmin).toBe(false);
    expect((await planRemoval(h.db, ["capo1@example.com", "capo2@example.com"])).removesLastAdmin).toBe(true);
  });

  it("non tocca account che non sono locali (Entra)", async () => {
    const [entra] = await h.db.insert(users).values({ subject: "oid-entra-1", email: "e@example.com", name: "E", role: "user" }).returning();
    expect(await removeLocalAccounts(h.db, [entra!.id])).toBe(0);
    expect(await h.db.select().from(users).where(eq(users.id, entra!.id))).toHaveLength(1);
  });
});

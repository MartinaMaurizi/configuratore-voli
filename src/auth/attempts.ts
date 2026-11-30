/**
 * Limite ai tentativi di accesso falliti, condiviso fra tutte le copie dell'app (tabella `login_failures`).
 *
 * Due contatori su una finestra mobile (default 15 minuti):
 *  - IP + email: chi prova a indovinare la password di una persona (default 5 tentativi);
 *  - solo IP: chi prova molte email diverse (default 30).
 * Un accesso riuscito azzera il primo. In memoria non basterebbe: con 2 copie dietro il bilanciatore i tentativi
 * diventerebbero 5 per copia.
 */
import { and, asc, count, eq, gt, inArray, lt } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { loginFailures } from "../db/schema.js";

export interface AttemptLimiter {
  /** secondi di attesa se bloccato, altrimenti 0 */
  blockedFor(ip: string, email: string): Promise<number>;
  fail(ip: string, email: string): Promise<void>;
  succeed(ip: string, email: string): Promise<void>;
}

export function attemptLimiter(db: Db, opts: { perAccount?: number; perIp?: number; windowMs?: number; now?: () => number } = {}): AttemptLimiter {
  const perAccount = opts.perAccount ?? 5;
  const perIp = opts.perIp ?? 30;
  const windowMs = opts.windowMs ?? 15 * 60_000;
  const now = opts.now ?? Date.now;
  const accountKey = (ip: string, email: string) => `a|${ip}|${email}`;
  const ipKey = (ip: string) => `i|${ip}`;

  /** Se la chiave ha almeno `max` errori nella finestra, il momento in cui il più vecchio "utile" esce dalla finestra. */
  async function unblockAt(key: string, max: number, since: Date): Promise<number | null> {
    const [c] = await db
      .select({ n: count() })
      .from(loginFailures)
      .where(and(eq(loginFailures.key, key), gt(loginFailures.at, since)));
    const n = c?.n ?? 0;
    if (n < max) return null;
    // il blocco finisce quando gli errori nella finestra scendono sotto `max`: cioè quando esce l'(n - max + 1)-esimo
    const [row] = await db
      .select({ at: loginFailures.at })
      .from(loginFailures)
      .where(and(eq(loginFailures.key, key), gt(loginFailures.at, since)))
      .orderBy(asc(loginFailures.at))
      .offset(n - max)
      .limit(1);
    return row ? row.at.getTime() + windowMs : null;
  }

  return {
    async blockedFor(ip, email) {
      const since = new Date(now() - windowMs);
      const ends = (await Promise.all([unblockAt(accountKey(ip, email), perAccount, since), unblockAt(ipKey(ip), perIp, since)])).filter(
        (x): x is number => x !== null,
      );
      if (!ends.length) return 0;
      return Math.max(1, Math.ceil((Math.max(...ends) - now()) / 1000));
    },

    async fail(ip, email) {
      const at = new Date(now());
      await db.insert(loginFailures).values([
        { key: accountKey(ip, email), at },
        { key: ipKey(ip), at },
      ]);
      // pulizia di ciò che è uscito dalla finestra: la tabella resta piccola senza un job a parte
      await db.delete(loginFailures).where(lt(loginFailures.at, new Date(now() - windowMs)));
    },

    async succeed(ip, email) {
      await db.delete(loginFailures).where(inArray(loginFailures.key, [accountKey(ip, email)]));
    },
  };
}

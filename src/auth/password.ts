/**
 * Password: hash con scrypt (node:crypto, nessuna dipendenza) e limite ai tentativi falliti.
 *
 * Formato salvato: `scrypt$N$r$p$<sale base64>$<hash base64>` — i parametri stanno nel valore, quindi si possono
 * alzare in futuro senza invalidare le password già salvate.
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

const scrypt = (password: string, salt: Buffer, keylen: number, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scryptCb(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))));

// N = 2^15, r = 8: circa 32 MB e qualche decina di millisecondi per verifica (raccomandazione OWASP)
const PARAMS = { N: 2 ** 15, r: 8, p: 1 };
const KEYLEN = 64;
const MAXMEM = 64 * 1024 * 1024;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 200;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, { ...PARAMS, maxmem: MAXMEM });
  return ["scrypt", PARAMS.N, PARAMS.r, PARAMS.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !n || !r || !p || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const key = await scrypt(password, Buffer.from(salt, "base64"), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: MAXMEM });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** Hash di una password casuale: si verifica anche quando l'utente non esiste, così il tempo di risposta non lo rivela. */
let decoy: Promise<string> | null = null;
export function decoyHash(): Promise<string> {
  decoy ??= hashPassword(randomBytes(24).toString("base64"));
  return decoy;
}

/** Regole minime: lunghezza, e non uguale all'email. Restituisce il problema o null. */
export function passwordProblem(password: string, email: string): string | null {
  if (password.length < PASSWORD_MIN) return `La password deve avere almeno ${PASSWORD_MIN} caratteri.`;
  if (password.length > PASSWORD_MAX) return `La password può avere al massimo ${PASSWORD_MAX} caratteri.`;
  if (password.trim().toLowerCase() === email.trim().toLowerCase()) return "La password non può essere uguale all'email.";
  return null;
}

/**
 * Limite ai tentativi falliti, in memoria: per coppia IP+email (indovinare la password di una persona) e per solo IP
 * (provare molte email). Un accesso riuscito azzera il conteggio della coppia. In memoria basta per una sola istanza.
 */
export function attemptLimiter(opts: { perAccount?: number; perIp?: number; windowMs?: number; now?: () => number } = {}) {
  const perAccount = opts.perAccount ?? 5;
  const perIp = opts.perIp ?? 30;
  const windowMs = opts.windowMs ?? 15 * 60_000;
  const now = opts.now ?? Date.now;
  const failures = new Map<string, number[]>();

  const recent = (key: string) => {
    const list = (failures.get(key) ?? []).filter((t) => t > now() - windowMs);
    if (list.length) failures.set(key, list);
    else failures.delete(key);
    return list;
  };

  return {
    /** Secondi di attesa se bloccato, altrimenti 0. */
    blockedFor(ip: string, email: string): number {
      const lists = [
        { list: recent(`a|${ip}|${email}`), max: perAccount },
        { list: recent(`i|${ip}`), max: perIp },
      ];
      const blocked = lists.filter((x) => x.list.length >= x.max);
      if (!blocked.length) return 0;
      const until = Math.max(...blocked.map((x) => x.list[x.list.length - x.max]! + windowMs));
      return Math.max(1, Math.ceil((until - now()) / 1000));
    },
    fail(ip: string, email: string) {
      for (const key of [`a|${ip}|${email}`, `i|${ip}`]) failures.set(key, [...recent(key), now()]);
    },
    succeed(ip: string, email: string) {
      failures.delete(`a|${ip}|${email}`);
    },
  };
}

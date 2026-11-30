/**
 * Sessione e rotte di accesso.
 *
 *   GET  /auth/login?next=/storico   → pagina di accesso (Microsoft e/o email e password);
 *                                      con solo Entra configurato porta subito a Microsoft
 *   GET  /auth/entra?next=…          → redirect a Entra ID
 *   GET  /auth/callback              → ritorno da Entra: verifica il codice, salva il profilo nel cookie
 *   POST /auth/password/login        → { email, password, next } con email e password
 *   POST /auth/password/register     → { name, email, password, next } nuovo account (se LOCAL_SIGNUP=1)
 *   GET  /auth/options               → metodi di accesso attivi (per la pagina)
 *   GET  /auth/logout                → cancella il cookie
 *   GET  /api/me                     → chi è collegato
 *
 * La sessione è un cookie cifrato e firmato (@fastify/secure-session): nessuna tabella delle sessioni.
 */
import { hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import secureSession from "@fastify/secure-session";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import type { IdentityProvider, PendingLogin } from "./entra.js";
import { attemptLimiter } from "./attempts.js";
import { decoyHash, hashPassword, passwordProblem, PASSWORD_MAX, verifyPassword } from "./password.js";
import { LoginRefused, localPath, profileFrom, type Profile } from "./profile.js";
import { actorLookup, audit, createLocalAccount, findLocalAccount, normalizeEmail, seesAll, type Actor } from "./users.js";

declare module "@fastify/secure-session" {
  interface SessionData {
    profile: Profile;
    pending: PendingLogin;
  }
}
declare module "fastify" {
  interface FastifyRequest {
    actor: Actor | null;
  }
}

/** Errore con stato HTTP e messaggio per l'utente: la pagina lo mostra così com'è. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** Per le API: l'utente collegato, altrimenti 401. */
export function requireActor(req: FastifyRequest): Actor {
  if (!req.actor) throw new HttpError(401, "Accesso richiesto");
  return req.actor;
}

/** Per le pagine: l'utente collegato, altrimenti redirect al login (e null). */
export function pageActor(req: FastifyRequest, reply: FastifyReply): Actor | null {
  if (req.actor) return req.actor;
  void reply.redirect(`/auth/login?next=${encodeURIComponent(req.url)}`);
  return null;
}

/** Indirizzo pubblico dell'app, da cui Entra deve tornare: PUBLIC_URL, oppure quello che vede il proxy. */
function baseUrl(req: FastifyRequest, config: Config): string {
  if (config.publicUrl) return config.publicUrl;
  // req.protocol considera X-Forwarded-Proto solo con TRUST_PROXY=1
  return `${req.protocol}://${req.host}`;
}

/**
 * Le richieste che cambiano lo stato dell'accesso arrivano solo dalle nostre pagine: corpo JSON (un form di un altro
 * sito non può inviarlo senza permesso CORS) e, se il browser lo dichiara, la stessa origine.
 */
function sameSiteJson(req: FastifyRequest, config: Config): void {
  if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "Richiesta non valida");
  const origin = req.headers.origin;
  if (origin && origin !== new URL(baseUrl(req, config)).origin) throw new HttpError(403, "Richiesta da un'altra origine");
}

const ROLE_NAME = { user: "", manager: "manager", admin: "amministratore" } as const;
const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");

const LOGGED_OUT_PAGE = `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sei uscito · Configuratore voli</title><link rel="icon" href="/static/ui/icon.svg" type="image/svg+xml"><link rel="stylesheet" href="/static/ui/app.css"></head>
<body><main class="page"><div class="banner"><h2>Sei uscito dal configuratore voli</h2><p>La sessione su questo browser è chiusa.</p>
<div class="acts"><a class="btn primary" href="/auth/login">Entra di nuovo</a></div></div></main></body></html>`;

const Email = z.string().trim().max(200).email("Scrivi un indirizzo email valido");
const LoginBody = z.object({ email: Email, password: z.string().min(1, "Scrivi la password").max(PASSWORD_MAX), next: z.string().optional() });
const RegisterBody = z.object({
  name: z.string().trim().min(1, "Scrivi il tuo nome").max(100),
  email: Email,
  password: z.string().max(PASSWORD_MAX),
  next: z.string().optional(),
});

/** Errori dei campi nel formato della pagina: { detail, errors: [{ path, message }] }. */
function fieldErrors(err: z.ZodError) {
  return new HttpError(400, "Controlla i campi", { errors: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
}

export async function setupAuth(app: FastifyInstance, opts: { config: Config; db: Db; identity: IdentityProvider | undefined }) {
  const { config, db, identity } = opts;
  const limiter = attemptLimiter(db);
  const loginPage = readFileSync(path.join(PUBLIC_DIR, "accedi.html"), "utf8");

  await app.register(secureSession, {
    // chiave a 32 byte derivata da APP_SECRET: cambiare il segreto chiude tutte le sessioni
    key: Buffer.from(hkdfSync("sha256", config.appSecret, "configuratore-voli", "cookie-di-sessione", 32)),
    cookieName: "voli_session",
    cookie: { path: "/", httpOnly: true, sameSite: "lax", secure: config.secureCookies, maxAge: 14 * 24 * 3600 },
  });

  const toActor = actorLookup(db);
  app.decorateRequest("actor", null);
  app.addHook("onRequest", async (req) => {
    if (req.url.startsWith("/static/")) return; // css, js e icone non hanno bisogno dell'utente
    const profile = req.session.get("profile") ?? config.devUser;
    req.actor = profile ? await toActor(profile) : null;
  });

  /** Accesso riuscito (qualsiasi metodo): profilo nel cookie e riga nell'audit. */
  async function signIn(req: FastifyRequest, profile: Profile, action: string): Promise<Actor> {
    req.session.set("profile", profile);
    const actor = await toActor(profile, { fresh: true });
    if (!actor) throw new HttpError(500, "Accesso non riuscito");
    await audit(db, actor.id, action, { email: profile.email, role: actor.role });
    return actor;
  }

  // ── pagina di accesso ──
  app.get("/auth/options", async () => ({ entra: !!identity, password: config.localAuth, signup: config.localSignup }));

  app.get("/auth/login", async (req, reply) => {
    const returnTo = localPath((req.query as { next?: unknown }).next);
    if (config.devAuthBypass || req.actor) return reply.redirect(returnTo ?? "/");
    if (config.localAuth) return reply.type("text/html; charset=utf-8").header("Cache-Control", "no-store").send(loginPage);
    return reply.redirect(`/auth/entra${returnTo ? `?next=${encodeURIComponent(returnTo)}` : ""}`);
  });

  // ── Entra ID ──
  app.get("/auth/entra", async (req, reply) => {
    if (!identity) throw new HttpError(404, "Accesso con Microsoft non configurato");
    const returnTo = localPath((req.query as { next?: unknown }).next);
    const { redirectTo, pending } = await identity.start(`${baseUrl(req, config)}/auth/callback`, returnTo);
    req.session.set("pending", pending);
    return reply.redirect(redirectTo.toString());
  });

  app.get("/auth/callback", async (req, reply) => {
    if (config.devAuthBypass) return reply.redirect("/");
    if (!identity) throw new HttpError(404, "Accesso con Microsoft non configurato");
    const pending = req.session.get("pending");
    req.session.set("pending", undefined); // un codice si usa una volta sola
    if (!pending) throw new HttpError(400, "Login scaduto o non avviato da qui: riprova ad accedere");

    let claims;
    try {
      claims = await identity.finish(new URL(req.url, baseUrl(req, config)), pending);
    } catch (err) {
      req.log.warn({ err }, "risposta di Entra non valida");
      throw new HttpError(400, "Accesso non riuscito: riprova");
    }

    let profile: Profile;
    try {
      profile = profileFrom(claims, config, (email) =>
        req.log.warn({ email }, "token senza gruppi (troppi gruppi): profilo user; usare gli App Roles"),
      );
    } catch (err) {
      if (!(err instanceof LoginRefused)) throw err;
      await audit(db, null, "login.denied", { who: claims.preferred_username ?? claims.email ?? claims.oid ?? claims.sub, reason: err.message });
      throw new HttpError(403, err.message);
    }
    await signIn(req, profile, "login");
    return reply.redirect(pending.returnTo ?? "/");
  });

  // ── email e password ──
  app.post("/auth/password/login", async (req) => {
    if (!config.localAuth) throw new HttpError(404, "Accesso con email e password non attivo");
    sameSiteJson(req, config);
    const body = LoginBody.safeParse(req.body);
    if (!body.success) throw fieldErrors(body.error);
    const email = normalizeEmail(body.data.email);

    const wait = await limiter.blockedFor(req.ip, email);
    if (wait) throw new HttpError(429, `Troppi tentativi non riusciti: riprova tra ${Math.ceil(wait / 60)} minuti.`, { retryAfter: wait });

    const account = await findLocalAccount(db, email);
    // con o senza account si verifica sempre un hash: il tempo di risposta non dice se l'email esiste
    const ok = await verifyPassword(body.data.password, account?.passwordHash ?? (await decoyHash()));
    if (!account || !account.passwordHash || !ok) {
      await limiter.fail(req.ip, email);
      await audit(db, account?.id ?? null, "login.password.failed", { email });
      throw new HttpError(401, "Email o password non corrette.");
    }
    await limiter.succeed(req.ip, email);
    await signIn(req, { subject: account.subject, email: account.email, name: account.name, role: account.role }, "login.password");
    return { redirect: localPath(body.data.next) ?? "/" };
  });

  app.post("/auth/password/register", async (req, reply) => {
    if (!config.localAuth || !config.localSignup) throw new HttpError(404, "Registrazione non attiva");
    sameSiteJson(req, config);
    const body = RegisterBody.safeParse(req.body);
    if (!body.success) throw fieldErrors(body.error);
    const problem = passwordProblem(body.data.password, body.data.email);
    if (problem) throw new HttpError(400, problem, { errors: [{ path: "password", message: problem }] });

    // chi si registra da solo è sempre user: l'email non è verificata, quindi ADMIN_USERS qui non vale
    const account = await createLocalAccount(db, {
      email: body.data.email,
      name: body.data.name,
      role: "user",
      passwordHash: await hashPassword(body.data.password),
    });
    if (!account) throw new HttpError(409, "Esiste già un account con questa email: accedi.", { errors: [{ path: "email", message: "Email già registrata" }] });
    await signIn(req, { subject: account.subject, email: account.email, name: account.name, role: account.role }, "register");
    return reply.code(201).send({ redirect: localPath(body.data.next) ?? "/" });
  });

  // ── uscita ──
  app.get("/auth/logout", async (req, reply) => {
    req.session.delete();
    // con l'utente di sviluppo non c'è un vero "fuori": si torna alla home
    return reply.redirect(config.devAuthBypass ? "/" : "/auth/uscito");
  });

  // pagina fissa, senza redirect automatico: altrimenti Entra rifarebbe subito l'accesso
  app.get("/auth/uscito", async (_req, reply) => reply.type("text/html; charset=utf-8").send(LOGGED_OUT_PAGE));

  app.get("/api/me", async (req) => {
    const a = requireActor(req);
    return { id: a.id, name: a.name, email: a.email, role: a.role, roleLabel: ROLE_NAME[a.role], seesAll: seesAll(a), devAuth: config.devAuthBypass };
  });
}

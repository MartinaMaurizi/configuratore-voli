/**
 * Sessione e rotte di accesso.
 *
 *   GET /auth/login?next=/storico   → redirect a Entra (o subito a `next` con l'utente di sviluppo)
 *   GET /auth/callback              → verifica il codice, salva il profilo nel cookie, torna a `next`
 *   GET /auth/logout                → cancella il cookie
 *   GET /api/me                     → chi è collegato
 *
 * La sessione è un cookie cifrato e firmato (@fastify/secure-session): nessuna tabella delle sessioni.
 */
import { hkdfSync } from "node:crypto";
import secureSession from "@fastify/secure-session";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import type { IdentityProvider, PendingLogin } from "./entra.js";
import { LoginRefused, localPath, profileFrom, type Profile } from "./profile.js";
import { actorLookup, audit, seesAll, type Actor } from "./users.js";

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
  const forwarded = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim();
  return `${forwarded || req.protocol}://${req.host}`;
}

const ROLE_NAME = { user: "", manager: "manager", admin: "amministratore" } as const;

const LOGGED_OUT_PAGE = `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sei uscito · Configuratore voli</title><link rel="icon" href="/static/ui/icon.svg" type="image/svg+xml"><link rel="stylesheet" href="/static/ui/app.css"></head>
<body><main class="page"><div class="banner"><h2>Sei uscito dal configuratore voli</h2><p>La sessione su questo browser è chiusa.</p>
<div class="acts"><a class="btn primary" href="/auth/login">Entra di nuovo</a></div></div></main></body></html>`;

export async function setupAuth(app: FastifyInstance, opts: { config: Config; db: Db; identity: IdentityProvider | undefined }) {
  const { config, db, identity } = opts;

  await app.register(secureSession, {
    // chiave a 32 byte derivata da APP_SECRET: cambiare il segreto chiude tutte le sessioni
    key: Buffer.from(hkdfSync("sha256", config.appSecret, "configuratore-voli", "cookie-di-sessione", 32)),
    cookieName: "voli_session",
    cookie: { path: "/", httpOnly: true, sameSite: "lax", secure: !config.devAuthBypass, maxAge: 14 * 24 * 3600 },
  });

  const toActor = actorLookup(db);
  app.decorateRequest("actor", null);
  app.addHook("onRequest", async (req) => {
    if (req.url.startsWith("/static/")) return; // css, js e icone non hanno bisogno dell'utente
    const profile = req.session.get("profile") ?? config.devUser;
    req.actor = profile ? await toActor(profile) : null;
  });

  app.get("/auth/login", async (req, reply) => {
    const returnTo = localPath((req.query as { next?: unknown }).next);
    if (config.devAuthBypass) return reply.redirect(returnTo ?? "/");
    if (!identity) throw new HttpError(503, "Accesso con Entra ID non configurato");
    const { redirectTo, pending } = await identity.start(`${baseUrl(req, config)}/auth/callback`, returnTo);
    req.session.set("pending", pending);
    return reply.redirect(redirectTo.toString());
  });

  app.get("/auth/callback", async (req, reply) => {
    if (config.devAuthBypass) return reply.redirect("/");
    if (!identity) throw new HttpError(503, "Accesso con Entra ID non configurato");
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

    req.session.set("profile", profile);
    const actor = await toActor(profile);
    await audit(db, actor.id, "login", { email: profile.email, role: profile.role });
    return reply.redirect(pending.returnTo ?? "/");
  });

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
